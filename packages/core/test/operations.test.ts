import { describe, expect, it } from "vitest";
import { getDailySeries, getReference, listPurchases, listSales } from "../src/index.js";
import { loadAssignment, pool, rub, useCleanDb } from "./helpers.js";

useCleanDb();

describe("динамика и списки операций", () => {
  it("выручка и прибыль по дням, дни без операций — нули", async () => {
    await loadAssignment();
    const days = await getDailySeries(pool, { from: "2026-12-04", to: "2026-12-07" });
    expect(days.map((d) => [d.day, d.revenue, d.profit])).toEqual([
      ["2026-12-04", 0, 0],
      ["2026-12-05", rub(3000), rub(650)],
      ["2026-12-06", rub(1500), rub(200)],
      ["2026-12-07", rub(2400), rub(760)],
    ]);
  });

  it("продажи с себестоимостью, расходами и прибылью", async () => {
    await loadAssignment();
    const sales = await listSales(pool, { from: "2026-12-01", to: "2026-12-31" });
    expect(sales.map((s) => [s.productName, s.marketplaceName, s.revenue, s.cogs, s.expenses, s.profit])).toEqual([
      ["Товар Б", "Ozon", rub(2400), rub(1200), rub(440), rub(760)],
      ["Товар А", "Wildberries", rub(1500), rub(1000), rub(300), rub(200)],
      ["Товар А", "Ozon", rub(3000), rub(1800), rub(550), rub(650)],
    ]);
  });

  it("поступления периода и справочники", async () => {
    await loadAssignment();
    const purchases = await listPurchases(pool, { from: "2026-12-01", to: "2026-12-03" });
    expect(purchases.map((p) => [p.productName, p.qty, p.amount])).toEqual([
      ["Товар А", 3, rub(3000)],
      ["Товар А", 1, rub(800)],
    ]);
    const ref = await getReference(pool);
    expect(ref.dataRange).toEqual({ from: "2026-12-01", to: "2026-12-07" });
    expect(ref.products.map((p) => p.name)).toEqual(["Товар А", "Товар Б"]);
  });
});
