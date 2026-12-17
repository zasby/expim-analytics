import "./env.js";
import pg from "pg";
import {
  createPool,
  drainQueue,
  enqueueFullRecalc,
  getDrilldown,
  getPnlReport,
  Ledger,
  migrate,
} from "../src/index.js";

/**
 * Нагрузочный замер на отдельной БД expim_bench.
 *   BENCH_PRODUCTS (1000), BENCH_SALES (1 000 000), BENCH_CONCURRENCY (8)
 * Данные генерируются SQL-ом напрямую (минуя Ledger), затем полный пересчёт
 * и замеры типовых операций: хвост задним числом, reprice, отчёт за год, детализация.
 */
const PRODUCTS = Number(process.env.BENCH_PRODUCTS ?? 1000);
const SALES = Number(process.env.BENCH_SALES ?? 1_000_000);
const CONCURRENCY = Number(process.env.BENCH_CONCURRENCY ?? 8);
const url = process.env.BENCH_DATABASE_URL ?? "postgres://expim:expim@localhost:5440/expim_bench";

await ensureDatabase(url);
const pool = createPool(url);
await migrate(pool, { reset: true });

const results: [string, string][] = [];
const time = async <T>(label: string, fn: () => Promise<T>, fmt?: (r: T) => string): Promise<T> => {
  const t = performance.now();
  const r = await fn();
  const ms = performance.now() - t;
  const line = ms > 10_000 ? `${(ms / 1000).toFixed(1)} с` : `${Math.round(ms)} мс`;
  results.push([label, fmt ? `${line} (${fmt(r)})` : line]);
  console.log(`${label}: ${results.at(-1)![1]}`);
  return r;
};

const purchasesPerProduct = 50;
await time("генерация данных", async () => {
  await pool.query(`
    INSERT INTO products (sku, name) SELECT 'SKU-' || g, 'Товар ' || g FROM generate_series(1, ${PRODUCTS}) g;
    INSERT INTO warehouses (code, name, type) VALUES ('own', 'Свой склад', 'own');
    INSERT INTO purchases (product_id, warehouse_id, qty, unit_cost, occurred_at)
      SELECT p, 1, 40 + (random() * 40)::int, (500 + random() * 700)::int * 100,
             timestamptz '2026-01-01 09:00+03' + (k * 7) * interval '1 day' + random() * interval '1 day'
      FROM generate_series(1, ${PRODUCTS}) p, generate_series(0, ${purchasesPerProduct - 1}) k;
    INSERT INTO stock_layers (product_id, warehouse_id, origin_purchase_id, purchase_id, unit_cost,
                              fifo_ts, fifo_id, created_ts, created_event_id, qty_in)
      SELECT product_id, warehouse_id, id, id, unit_cost, occurred_at, id, occurred_at, id, qty FROM purchases;
    INSERT INTO sales (marketplace_id, product_id, warehouse_id, qty, unit_price, occurred_at)
      SELECT 1 + (random() < 0.5)::int, 1 + (random() * (${PRODUCTS} - 1))::int, 1, 1 + (random() * 2)::int,
             (1000 + random() * 1500)::int * 100,
             timestamptz '2026-01-02 00:00+03' + random() * interval '363 days'
      FROM generate_series(1, ${SALES});
    INSERT INTO expenses (marketplace_id, product_id, warehouse_id, sale_id, type, amount, occurred_at)
      SELECT marketplace_id, product_id, warehouse_id, id, 'commission', qty * unit_price * 15 / 100, occurred_at
      FROM sales;
    ANALYZE;
  `);
});

await time(
  `полный пересчёт (${CONCURRENCY} обработчиков)`,
  async () => {
    await enqueueFullRecalc(pool);
    return drainQueue(pool, { concurrency: CONCURRENCY });
  },
  (r) => `${r.pairs} пар, ${r.events.toLocaleString("ru-RU")} событий, ${r.allocations.toLocaleString("ru-RU")} распределений`,
);
await pool.query("ANALYZE");

const counts = await pool.query(
  "SELECT (SELECT count(*) FROM sales) s, (SELECT count(*) FROM fifo_allocations) a, (SELECT count(*) FROM daily_pnl) d",
);
console.log(`строк: продажи ${counts.rows[0].s}, распределения ${counts.rows[0].a}, daily_pnl ${counts.rows[0].d}`);

const ledger = new Ledger(pool);
const sale = (days: number) => ({
  marketplaceId: 1,
  productId: 1,
  warehouseId: 1,
  qty: 1,
  unitPrice: 150000,
  occurredAt: new Date(Date.UTC(2026, 11, 31) - days * 86_400_000),
});

for (const days of [1, 30, 300]) {
  await time(
    `продажа задним числом на ${days} дн.: запись + пересчёт хвоста`,
    async () => {
      await ledger.recordSale(sale(days));
      return drainQueue(pool);
    },
    (r) => `${r.events} событий в хвосте`,
  );
}

const { rows: pur } = await pool.query("SELECT id FROM purchases WHERE product_id = 2 ORDER BY occurred_at LIMIT 1");
await time("reprice первой партии товара", async () => {
  await ledger.updatePurchase(pur[0].id, { unitCost: 99900 });
  return drainQueue(pool);
});

for (let i = 0; i < 2; i++) await getPnlReport(pool, { from: "2026-01-01", to: "2026-12-31" }); // прогрев
await time(
  "отчёт P&L за год (все товары × площадки)",
  () => getPnlReport(pool, { from: "2026-01-01", to: "2026-12-31" }),
  (r) => `${r.rows.length} строк`,
);
await time(
  "отчёт P&L за месяц",
  () => getPnlReport(pool, { from: "2026-11-01", to: "2026-11-30" }),
  (r) => `${r.rows.length} строк`,
);
await time(
  "детализация товар × площадка за месяц",
  () => getDrilldown(pool, { from: "2026-11-01", to: "2026-11-30", productId: 3, marketplaceId: 1 }),
  (r) => `${r.operations.length} операций`,
);

console.log("\n| Операция | Время |\n|---|---|");
for (const [k, v] of results) console.log(`| ${k} | ${v} |`);
await pool.end();

async function ensureDatabase(connectionString: string) {
  const target = new URL(connectionString);
  const dbName = target.pathname.slice(1);
  const admin = new URL(connectionString);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
  if (!rowCount) await client.query(`CREATE DATABASE "${dbName}"`);
  await client.end();
}
