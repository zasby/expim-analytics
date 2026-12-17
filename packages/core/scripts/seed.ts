import "./env.js";
import { createPool, drainQueue, getPnlReport, getStock, loadFixture, readFixture } from "../src/index.js";

const pool = createPool();
const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM purchases");
if (rows[0]!.n > 0) {
  console.log("Данные уже загружены. Для чистой загрузки: pnpm db:reset");
} else {
  await loadFixture(pool, readFixture("assignment"));
  const drained = await drainQueue(pool);
  console.log(`Загружено, пересчитано пар: ${drained.pairs}`);
}
const report = await getPnlReport(pool, { from: "2026-12-01", to: "2026-12-31" });
const stock = await getStock(pool);
const rub = (k: number) => (k / 100).toLocaleString("ru-RU");
console.log(
  `Выручка ${rub(report.total?.revenue ?? 0)} ₽, прибыль ${rub(report.total?.profit ?? 0)} ₽, ` +
    `маржа ${report.total?.marginPct ?? 0}%, в остатках ${rub(stock.totalValue)} ₽`,
);
await pool.end();
