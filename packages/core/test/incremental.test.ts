import { describe, expect, it } from "vitest";
import { drainQueue, getPnlReport, getStock, ValidationError } from "../src/index.js";
import {
  at, id, ledger, loadAssignment, pool, purchaseOf, queueRows, rub, saleByExternal, saleCost, useCleanDb,
} from "./helpers.js";

useCleanDb();

async function allocationsOf(sku: string) {
  const { rows } = await pool.query(
    "SELECT * FROM fifo_allocations WHERE product_id = $1 ORDER BY id",
    [await id("products", sku)],
  );
  return rows;
}

describe("инкрементальный пересчёт", () => {
  it("продажа задним числом сдвигает FIFO только по своей паре", async () => {
    await loadAssignment();
    const allocationsB = await allocationsOf("B");

    await ledger.recordSale({
      marketplaceId: 2,
      productId: await id("products", "A"),
      warehouseId: await id("warehouses", "own"),
      qty: 1,
      unitPrice: rub(1500),
      occurredAt: at("04.12"),
    });
    expect((await queueRows()).map((q) => q.fifo_dirty_from)).toEqual([at("04.12")]);
    const drained = await drainQueue(pool);
    expect(drained.pairs).toBe(1);

    const { rows } = await pool.query("SELECT id FROM sales WHERE occurred_at = $1", [at("04.12")]);
    expect((await saleCost(rows[0].id)).cost).toBe(rub(800));
    expect((await saleCost(await saleByExternal("posting-1"))).cost).toBe(rub(2000));
    expect((await saleCost(await saleByExternal("srid-1"))).cost).toBe(rub(1000));

    const stock = await getStock(pool);
    expect(stock.byProduct.find((p) => p.productName === "Товар А")).toBeUndefined(); // 4 закуплено, 4 продано
    expect(await allocationsOf("B")).toEqual(allocationsB);
  });

  it("хвост не переписывает распределения до T", async () => {
    await loadAssignment();
    const before = (await saleCost(await saleByExternal("posting-1"))).rows;
    const beforeWb = (await saleCost(await saleByExternal("srid-1"))).rows;

    await ledger.recordSale({
      marketplaceId: 1,
      productId: await id("products", "A"),
      warehouseId: await id("warehouses", "own"),
      qty: 1,
      unitPrice: rub(1500),
      occurredAt: at("06.12", "15:00"),
    });
    const drained = await drainQueue(pool);

    expect((await saleCost(await saleByExternal("posting-1"))).rows).toEqual(before); // те же строки, те же id
    expect((await saleCost(await saleByExternal("srid-1"))).rows).toEqual(beforeWb); // 06.12 12:00 < T
    expect(drained.events).toBe(1); // в хвосте только новая продажа 06.12 15:00
  });

  it("reprice: цена партии меняется без replay", async () => {
    await loadAssignment();
    const before = (await saleCost(await saleByExternal("posting-1"))).rows;

    await ledger.updatePurchase(await purchaseOf("A", "01.12"), { unitCost: rub(900) });
    const queued = await queueRows();
    expect(queued).toHaveLength(1);
    expect(queued[0].fifo_dirty_from).toBeNull();
    expect(queued[0].pnl_dirty_from).toEqual(at("05.12"));

    const drained = await drainQueue(pool);
    expect(drained.events).toBe(0);
    const after = await saleCost(await saleByExternal("posting-1"));
    expect(after.cost).toBe(rub(1900));
    expect(after.rows.map((r) => [r.id, r.qty])).toEqual(before.map((r) => [r.id, r.qty]));

    const report = await getPnlReport(pool, { from: "2026-12-01", to: "2026-12-07" });
    expect(report.total?.profit).toBe(rub(1510));
  });

  it("возврат восстанавливает последний списанный слой", async () => {
    await loadAssignment();
    const returnId = await ledger.recordReturn({ saleId: await saleByExternal("posting-1"), qty: 1, occurredAt: at("08.12") });
    await drainQueue(pool);

    const { rows } = await pool.query(
      `SELECT a.qty, a.unit_cost, pu.occurred_at FROM fifo_allocations a JOIN purchases pu ON pu.id = a.origin_purchase_id
       WHERE a.consumer_type = 'return' AND a.consumer_id = $1`,
      [returnId],
    );
    expect(rows).toEqual([{ qty: -1, unit_cost: rub(1000), occurred_at: at("03.12", "10:00") }]);

    const stock = await getStock(pool);
    expect(stock.byProduct.find((p) => p.productName === "Товар А")).toMatchObject({ qty: 2, value: rub(2000) });

    const day = await getPnlReport(pool, { from: "2026-12-08", to: "2026-12-08" });
    expect(day.total).toMatchObject({ qty: -1, revenue: -rub(1500), cogs: -rub(1000) });
  });

  it("возврат больше проданного отклоняется", async () => {
    await loadAssignment();
    await expect(
      ledger.recordReturn({ saleId: await saleByExternal("posting-1"), qty: 3, occurredAt: at("08.12") }),
    ).rejects.toThrow(ValidationError);
  });

  it("уменьшение поступления задним числом даёт uncovered", async () => {
    await loadAssignment();
    await ledger.updatePurchase(await purchaseOf("B", "04.12"), { qty: 1 });
    await drainQueue(pool);

    const sale = await saleByExternal("posting-2");
    const { rows } = await saleCost(sale);
    expect(rows.map((r) => [r.layer_id === null, r.qty, r.unit_cost])).toEqual([
      [false, 1, rub(600)],
      [true, 1, 0],
    ]);
    const { rows: s } = await pool.query("SELECT uncovered FROM sales WHERE id = $1", [sale]);
    expect(s[0].uncovered).toBe(true);
    const report = await getPnlReport(pool, { from: "2026-12-07", to: "2026-12-07" });
    expect(report.total?.uncoveredQty).toBe(1);
  });

  it("ручная продажа больше остатка отклоняется", async () => {
    await loadAssignment();
    await expect(
      ledger.recordSale(
        {
          marketplaceId: 1,
          productId: await id("products", "B"),
          warehouseId: await id("warehouses", "own"),
          qty: 10,
          unitPrice: rub(1200),
          occurredAt: at("10.12"),
        },
        { validateStock: true },
      ),
    ).rejects.toThrow(/Недостаточно остатка: доступно 3/);
  });
});
