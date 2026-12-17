import { describe, expect, it } from "vitest";
import { getDrilldown, getPnlReport, getStock } from "../src/index.js";
import { id, loadAssignment, pool, rub, saleByExternal, saleCost, useCleanDb } from "./helpers.js";

useCleanDb();

describe("эталонные данные задания", () => {
  it("себестоимость продаж по FIFO", async () => {
    await loadAssignment();
    expect((await saleCost(await saleByExternal("posting-1"))).cost).toBe(rub(1800)); // 1×800 + 1×1000
    expect((await saleCost(await saleByExternal("srid-1"))).cost).toBe(rub(1000)); // 1×1000
    expect((await saleCost(await saleByExternal("posting-2"))).cost).toBe(rub(1200)); // 2×600
  });

  it("остатки и их стоимость: текущие и на дату", async () => {
    await loadAssignment();
    const now = await getStock(pool);
    expect(now.byProduct.map((p) => [p.productName, p.qty, p.value])).toEqual([
      ["Товар А", 1, rub(1000)],
      ["Товар Б", 3, rub(1800)],
    ]);
    expect(now.totalValue).toBe(rub(2800));

    const asOf = await getStock(pool, { asOf: "2026-12-05" });
    expect(asOf.byProduct.map((p) => [p.productName, p.qty, p.value])).toEqual([
      ["Товар А", 2, rub(2000)],
      ["Товар Б", 5, rub(3000)],
    ]);
  });

  it("отчёт P&L за 01.12–07.12 по товарам и площадкам", async () => {
    await loadAssignment();
    const report = await getPnlReport(pool, { from: "2026-12-01", to: "2026-12-07" });
    const slice = report.rows
      .filter((r) => r.level === "product_marketplace")
      .map((r) => [r.productName, r.marketplaceName, r.revenue, r.cogs, r.expenses, r.profit, r.marginPct]);
    expect(slice).toEqual([
      ["Товар А", "Ozon", rub(3000), rub(1800), rub(550), rub(650), 21.7],
      ["Товар А", "Wildberries", rub(1500), rub(1000), rub(300), rub(200), 13.3],
      ["Товар Б", "Ozon", rub(2400), rub(1200), rub(440), rub(760), 31.7],
    ]);
    expect(report.total).toMatchObject({
      revenue: rub(6900),
      cogs: rub(4000),
      expenses: rub(1290),
      profit: rub(1610),
      marginPct: 23.3,
    });
    expect(report.freshness.stale).toBe(false);
  });

  it("фильтр по периоду 06.12–07.12", async () => {
    await loadAssignment();
    const report = await getPnlReport(pool, { from: "2026-12-06", to: "2026-12-07" });
    expect(report.total).toMatchObject({ revenue: rub(3900), profit: rub(960) });
  });

  it("строка daily_pnl за 05.12 «Товар А» / Ozon", async () => {
    await loadAssignment();
    const { rows } = await pool.query(
      `SELECT revenue, cogs, commission, logistics, ads FROM daily_pnl
       WHERE day = '2026-12-05' AND product_id = $1 AND marketplace_id = 1`,
      [await id("products", "A")],
    );
    expect(rows).toEqual([
      { revenue: rub(3000), cogs: rub(1800), commission: rub(300), logistics: rub(100), ads: rub(150) },
    ]);
  });

  it("детализация прибыли «Товар А» / Ozon до операций", async () => {
    await loadAssignment();
    const d = await getDrilldown(pool, {
      from: "2026-12-01",
      to: "2026-12-07",
      productId: await id("products", "A"),
      marketplaceId: 1,
    });
    expect(d.operations).toHaveLength(1);
    const sale = d.operations[0]!;
    expect([sale.qty, sale.unitPrice, sale.revenue]).toEqual([2, rub(1500), rub(3000)]);
    expect(sale.allocations.map((a) => [a.purchasedAt?.toISOString().slice(0, 10), a.qty, a.unitCost])).toEqual([
      ["2026-12-01", 1, rub(800)],
      ["2026-12-03", 1, rub(1000)],
    ]);
    expect(d.expenses.map((e) => e.amount).sort((a, b) => b - a)).toEqual([rub(300), rub(150), rub(100)]);
    expect(d.totals.profit).toBe(rub(650));
  });
});
