import { describe, expect, it } from "vitest";
import { drainQueue, enqueueFullRecalc, loadFixture, ValidationError } from "../src/index.js";
import { assignment, id, ledger, pool, rub, useCleanDb } from "./helpers.js";
import { referenceOnly } from "../src/fixtures.js";

useCleanDb();

/** Детерминированный PRNG (mulberry32): падение воспроизводится по seed. */
function rng(seed: number) {
  let a = seed;
  const next = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)]!,
    chance: (p: number) => next() < p,
  };
}

async function snapshot() {
  const q = async (sql: string) => (await pool.query(sql)).rows;
  return {
    allocations: await q(
      `SELECT consumer_type, consumer_id, warehouse_id, layer_id, origin_purchase_id, qty, unit_cost, order_ts
       FROM fifo_allocations ORDER BY consumer_type, consumer_id, id`,
    ),
    layers: await q("SELECT id, warehouse_id, qty_in, qty_remaining, unit_cost, fifo_ts FROM stock_layers ORDER BY id"),
    pnl: await q("SELECT * FROM daily_pnl ORDER BY day, product_id, marketplace_id, warehouse_id"),
    uncovered: await q("SELECT id, uncovered FROM sales ORDER BY id"),
  };
}

/** Инварианты учёта, которые должны держаться на любой истории операций. */
async function assertInvariants() {
  const q = async (sql: string) => (await pool.query(sql)).rows[0];
  // остаток слоя не отрицательный и не больше поступившего
  expect(await q("SELECT count(*)::int AS n FROM stock_layers WHERE qty_remaining < 0 OR qty_remaining > qty_in")).toEqual({ n: 0 });
  // по каждой продаже списано ровно её количество
  expect(
    await q(`SELECT count(*)::int AS n FROM sales s
             WHERE s.qty <> (SELECT COALESCE(SUM(qty), 0) FROM fifo_allocations a
                             WHERE a.product_id = s.product_id AND a.consumer_type = 'sale' AND a.consumer_id = s.id)`),
  ).toEqual({ n: 0 });
  // возвращено не больше проданного, и каждый возврат позже своей продажи
  expect(
    await q(`SELECT count(*)::int AS n FROM sales s
             WHERE (SELECT COALESCE(SUM(qty), 0) FROM returns r WHERE r.sale_id = s.id) > s.qty
                OR EXISTS (SELECT 1 FROM returns r WHERE r.sale_id = s.id AND r.occurred_at <= s.occurred_at)`),
  ).toEqual({ n: 0 });
  // каждый возврат восстановил ровно своё количество
  expect(
    await q(`SELECT count(*)::int AS n FROM returns r
             WHERE r.qty <> -(SELECT COALESCE(SUM(qty), 0) FROM fifo_allocations a
                              WHERE a.product_id = r.product_id AND a.consumer_type = 'return' AND a.consumer_id = r.id)`),
  ).toEqual({ n: 0 });
}

async function randomHistory(seed: number, steps: number) {
  const r = rng(seed);
  await loadFixture(pool, referenceOnly(assignment));
  const products = [await id("products", "A"), await id("products", "B")];
  const own = await id("warehouses", "own");
  const fbo = [await id("warehouses", "ozon-fbo"), await id("warehouses", "wb-fbo")];
  const warehouses = [own, ...fbo];
  const ts = () => new Date(Date.UTC(2026, 11, r.int(1, 20), r.int(6, 18), r.pick([0, 0, 30])));
  const purchases: number[] = [];
  const sales: { id: number; at: Date }[] = [];

  for (let i = 0; i < steps; i++) {
    const op = r.int(0, 9);
    const productId = r.pick(products);
    try {
      if (op <= 2 || purchases.length === 0) {
        purchases.push(
          await ledger.recordPurchase({ productId, warehouseId: own, qty: r.int(1, 5), unitCost: rub(r.int(5, 12) * 100), occurredAt: ts() }),
        );
      } else if (op <= 4) {
        const at = ts();
        const id = await ledger.recordSale({
          marketplaceId: r.int(1, 2), productId, warehouseId: r.pick(warehouses), qty: r.int(1, 3), unitPrice: rub(1500), occurredAt: at,
        });
        sales.push({ id, at });
        if (r.chance(0.5)) {
          await ledger.recordExpense({ marketplaceId: 1, productId, type: "commission", amount: rub(100), occurredAt: at, saleId: id });
        }
      } else if (op === 5) {
        await ledger.recordTransfer({ productId, fromWarehouseId: own, toWarehouseId: r.pick(fbo), qty: r.int(1, 3), occurredAt: ts() });
      } else if (op === 6 && sales.length) {
        const s = r.pick(sales);
        // 0 ч — возврат в момент продажи: должен отклоняться, а не ломать себестоимость
        await ledger.recordReturn({ saleId: s.id, qty: 1, occurredAt: new Date(s.at.getTime() + r.int(0, 72) * 3_600_000) });
      } else if (op === 7) {
        const p = r.pick(purchases);
        await ledger.updatePurchase(p, r.chance(0.5) ? { unitCost: rub(r.int(5, 12) * 100) } : { qty: r.int(1, 5) });
      } else if (op === 8) {
        await ledger.updatePurchase(r.pick(purchases), { occurredAt: ts() });
      } else if (sales.length) {
        const s = r.pick(sales);
        const at = ts();
        await ledger.updateSale(s.id, r.chance(0.5) ? { occurredAt: at } : { qty: r.int(1, 3) });
        s.at = at;
      }
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err; // недопустимый возврат — пропускаем
    }
    if (r.chance(0.4)) await drainQueue(pool, { concurrency: 2 });
  }
  await drainQueue(pool, { concurrency: 2 });
}

describe("инкрементальный пересчёт совпадает с полным", () => {
  for (const seed of Array.from({ length: Number(process.env.PROPERTY_SEEDS ?? 8) }, (_, i) => i + 1)) {
    it(`seed ${seed}`, async () => {
      await randomHistory(seed, 60);
      const incremental = await snapshot();
      await enqueueFullRecalc(pool);
      await drainQueue(pool, { concurrency: 2 });
      const full = await snapshot();
      expect(incremental).toEqual(full);
      await assertInvariants();
    });
  }
});
