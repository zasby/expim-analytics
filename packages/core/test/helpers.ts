import "../scripts/env.js";
import { afterAll, beforeEach } from "vitest";
import { createPool, drainQueue, Ledger, loadFixture, readFixture, referenceOnly } from "../src/index.js";

export const pool = createPool(process.env.TEST_DATABASE_URL);
export const ledger = new Ledger(pool);

export const assignment = readFixture("assignment");
export const fboScenario = readFixture("fbo-scenario");

const TABLES = [
  "raw_events", "recalc_queue", "daily_pnl", "fifo_allocations", "stock_layers", "expenses",
  "returns", "transfers", "sales", "purchases", "marketplace_listings", "warehouses", "products",
];

export function useCleanDb() {
  beforeEach(async () => {
    await pool.query(`TRUNCATE ${TABLES.join(", ")} RESTART IDENTITY CASCADE`);
    await pool.query("ALTER SEQUENCE operation_id_seq RESTART");
  });
  afterAll(() => pool.end());
}

/** Данные задания, загруженные и пересчитанные. */
export async function loadAssignment() {
  await loadFixture(pool, assignment);
  await drainQueue(pool);
}

/** Справочники задания + сценарий FBO. */
export async function loadFboScenario() {
  await loadFixture(pool, referenceOnly(assignment));
  await loadFixture(pool, fboScenario);
  await drainQueue(pool);
}

export const rub = (v: number) => v * 100;
export const at = (ddmm: string, time = "12:00") => {
  const [d, m] = ddmm.split(".");
  return new Date(`2026-${m}-${d}T${time}:00+03:00`);
};

export async function id(table: "products" | "warehouses", key: string): Promise<number> {
  const col = table === "products" ? "sku" : "code";
  const { rows } = await pool.query<{ id: number }>(`SELECT id FROM ${table} WHERE ${col} = $1`, [key]);
  return rows[0]!.id;
}

export async function saleByExternal(externalId: string): Promise<number> {
  const { rows } = await pool.query<{ normalized_id: number }>(
    "SELECT normalized_id FROM raw_events WHERE external_id = $1 AND normalized_table = 'sales'",
    [externalId],
  );
  return rows[0]!.normalized_id;
}

export async function purchaseOf(sku: string, ddmm: string): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `SELECT pu.id FROM purchases pu JOIN products p ON p.id = pu.product_id
     WHERE p.sku = $1 AND (pu.occurred_at AT TIME ZONE 'Europe/Moscow')::date = $2::date`,
    [sku, `2026-${ddmm.split(".")[1]}-${ddmm.split(".")[0]}`],
  );
  return rows[0]!.id;
}

/** Себестоимость продажи (копейки) и её распределения. */
export async function saleCost(saleId: number) {
  const { rows } = await pool.query<{ id: number; layer_id: number | null; qty: number; unit_cost: number }>(
    "SELECT id, layer_id, qty, unit_cost FROM fifo_allocations WHERE consumer_type = 'sale' AND consumer_id = $1 ORDER BY id",
    [saleId],
  );
  return { cost: rows.reduce((s, r) => s + r.qty * r.unit_cost, 0), rows };
}

export async function queueRows() {
  const { rows } = await pool.query("SELECT * FROM recalc_queue ORDER BY product_id, warehouse_id");
  return rows;
}
