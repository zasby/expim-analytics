import { describe, expect, it } from "vitest";
import { drainQueue, getStock } from "../src/index.js";
import { at, id, ledger, loadFboScenario, pool, purchaseOf, queueRows, rub, saleByExternal, saleCost, useCleanDb } from "./helpers.js";

useCleanDb();

async function fboLayers() {
  const { rows } = await pool.query(
    `SELECT l.qty_in, l.unit_cost FROM stock_layers l JOIN warehouses w ON w.id = l.warehouse_id
     WHERE w.code = 'ozon-fbo' AND l.qty_in > 0 ORDER BY l.fifo_ts, l.id`,
  );
  return rows.map((r) => [r.qty_in, r.unit_cost]);
}

describe("FBO: перемещения и каскад", () => {
  it("слои переезжают на склад площадки со своей себестоимостью", async () => {
    await loadFboScenario();
    expect(await fboLayers()).toEqual([
      [1, rub(800)],
      [1, rub(1000)],
    ]);
    expect((await saleCost(await saleByExternal("fbo-posting-1"))).cost).toBe(rub(1800));

    const stock = await getStock(pool);
    expect(stock.layers.map((l) => [l.warehouseName, l.qty, l.unitCost])).toEqual([["Свой склад", 2, rub(1000)]]);
  });

  it("исправление поступления каскадом пересчитывает склад назначения", async () => {
    await loadFboScenario();
    await ledger.updatePurchase(await purchaseOf("A", "01.12"), { qty: 2 });

    // сначала грязный только источник; назначение пометит его пересчёт
    expect((await queueRows()).map((q) => q.warehouse_id)).toEqual([await id("warehouses", "own")]);
    const drained = await drainQueue(pool);
    expect(drained.cascaded).toBe(1);
    expect(drained.pairs).toBe(2);

    expect(await fboLayers()).toEqual([[2, rub(800)]]);
    expect((await saleCost(await saleByExternal("fbo-posting-1"))).cost).toBe(rub(1600));
  });

  it("reprice доходит до слоёв на складе площадки без replay", async () => {
    await loadFboScenario();
    await ledger.updatePurchase(await purchaseOf("A", "01.12"), { unitCost: rub(900) });
    const drained = await drainQueue(pool);
    expect(drained.events).toBe(0);
    expect((await saleCost(await saleByExternal("fbo-posting-1"))).cost).toBe(rub(1900));
  });

  it("перенос даты поступления меняет порядок FIFO и на складе назначения", async () => {
    await loadFboScenario();
    // партия 01.12 по 800 «переезжает» на 03.12 11:00 — теперь она после партии 03.12 10:00 по 1000
    await ledger.updatePurchase(await purchaseOf("A", "01.12"), { occurredAt: at("03.12", "11:00") });
    await drainQueue(pool);
    expect(await fboLayers()).toEqual([[2, rub(1000)]]);
    expect((await saleCost(await saleByExternal("fbo-posting-1"))).cost).toBe(rub(2000));
  });
});
