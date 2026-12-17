import { describe, expect, it } from "vitest";
import { drainQueue, ingestEvent, loadFixture, referenceOnly, ValidationError } from "../src/index.js";
import { assignment, at, id, ledger, loadAssignment, pool, rub, saleByExternal, useCleanDb } from "./helpers.js";

useCleanDb();

const count = async (table: string) => (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

describe("исправления по ревью", () => {
  it("возврат в тот же момент, что и продажа, отклоняется", async () => {
    await loadAssignment();
    await expect(
      ledger.recordReturn({ saleId: await saleByExternal("posting-1"), qty: 1, occurredAt: at("05.12") }),
    ).rejects.toThrow("Возврат должен быть позже продажи");
  });

  it("параллельная доставка одного нового события не создаёт дублей", async () => {
    await loadFixture(pool, referenceOnly(assignment));
    const events = Array.from({ length: 20 }, (_, i) => ({
      kind: "sale" as const,
      externalId: `race-${i}`,
      sku: "OZ-A-001",
      qty: 1,
      unitPrice: rub(1500),
      occurredAt: "2026-12-05T12:00:00+03:00",
    }));
    const results = await Promise.all(events.flatMap((e) => Array.from({ length: 4 }, () => ingestEvent(pool, "ozon", e))));
    expect(await count("sales")).toBe(20);
    expect(results.filter((r) => r === "created")).toHaveLength(20);
  });

  it("исправление продажи не может уменьшить её ниже возвращённого или перенести за возврат", async () => {
    await loadAssignment();
    const sale = await saleByExternal("posting-1");
    await ledger.recordReturn({ saleId: sale, qty: 2, occurredAt: at("06.12") });
    await expect(ledger.updateSale(sale, { qty: 1 })).rejects.toThrow("уже возвращено 2 шт");
    await expect(ledger.updateSale(sale, { occurredAt: at("07.12") })).rejects.toThrow(ValidationError);
    await expect(ingestEvent(pool, "ozon", {
      kind: "sale", externalId: "posting-1", sku: "OZ-A-001", qty: 1, unitPrice: rub(1500), occurredAt: "2026-12-05T12:00:00+03:00",
    })).rejects.toThrow(ValidationError);
  });

  it("ручная продажа задним числом не может забрать товар у уже проведённых продаж", async () => {
    await loadFixture(pool, referenceOnly(assignment));
    const productId = await id("products", "A");
    const warehouseId = await id("warehouses", "own");
    const sale = (occurredAt: Date) => ({ marketplaceId: 1, productId, warehouseId, qty: 1, unitPrice: rub(1500), occurredAt });
    await ledger.recordPurchase({ productId, warehouseId, qty: 1, unitCost: rub(1000), occurredAt: at("10.12", "10:00") });
    await ledger.recordSale(sale(at("11.12")));
    await ledger.recordPurchase({ productId, warehouseId, qty: 1, unitCost: rub(1000), occurredAt: at("20.12", "10:00") });
    await drainQueue(pool);

    // текущий остаток 1 шт, но на 10.12 свободного товара нет: продажа 11.12 осталась бы без себестоимости
    await expect(ledger.recordSale(sale(at("10.12")), { validateStock: true })).rejects.toThrow(
      "Недостаточно остатка: доступно 0, запрошено 1",
    );
    await expect(ledger.recordSale(sale(at("09.12")), { validateStock: true })).rejects.toThrow(ValidationError);
    expect(await count("sales")).toBe(1);
    const { rows } = await pool.query("SELECT bool_or(uncovered) AS any FROM sales");
    expect(rows[0].any).toBe(false);

    // после второго поступления продать можно
    await ledger.recordSale(sale(at("20.12")), { validateStock: true });
    expect(await count("sales")).toBe(2);
  });

  it("расход должен совпадать с продажей по товару и площадке, FBO-склад — со своей площадкой", async () => {
    await loadAssignment();
    await expect(
      ledger.recordExpense({
        marketplaceId: 2, productId: await id("products", "A"), type: "ads", amount: rub(10),
        occurredAt: at("05.12"), saleId: await saleByExternal("posting-1"),
      }),
    ).rejects.toThrow("другому товару или площадке");
    await expect(
      ledger.recordSale({
        marketplaceId: 2, productId: await id("products", "A"), warehouseId: await id("warehouses", "ozon-fbo"),
        qty: 1, unitPrice: rub(1500), occurredAt: at("08.12"),
      }),
    ).rejects.toThrow("только на его площадке");
  });
});
