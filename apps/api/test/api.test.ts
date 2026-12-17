import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createPool, drainQueue, loadFixture, readFixture } from "@expim/core";
import { buildApp } from "../src/app.js";
import { API_TEST_DB } from "./global-setup.js";

const pool = createPool(process.env.API_TEST_DATABASE_URL ?? API_TEST_DB);
const app = buildApp(pool);

beforeEach(async () => {
  await pool.query(
    `TRUNCATE raw_events, recalc_queue, daily_pnl, fifo_allocations, stock_layers, expenses, returns, transfers,
              sales, purchases, marketplace_listings, warehouses, products RESTART IDENTITY CASCADE`,
  );
  await loadFixture(pool, readFixture("assignment"));
  await drainQueue(pool);
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

const get = async (url: string) => {
  const res = await app.inject({ method: "GET", url });
  return { status: res.statusCode, body: res.json() };
};
const post = async (url: string, payload: object) => {
  const res = await app.inject({ method: "POST", url, payload });
  return { status: res.statusCode, body: res.json() };
};

const saleB = { marketplaceId: 1, productId: 2, warehouseId: 1, unitPrice: 120000, occurredAt: "2026-12-08T12:00:00+03:00" };

describe("API", () => {
  it("отчёт за неделю задания", async () => {
    const { status, body } = await get("/api/report?from=2026-12-01&to=2026-12-07");
    expect(status).toBe(200);
    expect(body.total).toMatchObject({ revenue: 690000, profit: 161000, marginPct: 23.3 });
  });

  it("динамика по дням", async () => {
    const { body } = await get("/api/daily?from=2026-12-05&to=2026-12-07");
    expect(body.map((d: { day: string; revenue: number; profit: number }) => [d.day, d.revenue, d.profit])).toEqual([
      ["2026-12-05", 300000, 65000],
      ["2026-12-06", 150000, 20000],
      ["2026-12-07", 240000, 76000],
    ]);
  });

  it("некорректный период — 400", async () => {
    expect((await get("/api/report?from=2026-12-07&to=2026-12-01")).status).toBe(400);
    expect((await get("/api/report?from=7.12&to=2026-12-01")).status).toBe(400);
  });

  it("новая продажа меняет отчёт", async () => {
    const res = await post("/api/sales", { ...saleB, qty: 1 });
    expect(res.status).toBe(201);
    const { body } = await get("/api/report?from=2026-12-01&to=2026-12-08");
    expect(body.total).toMatchObject({ revenue: 810000, cogs: 460000 });
  });

  it("продажа больше остатка — 400 с текстом", async () => {
    const res = await post("/api/sales", { ...saleB, qty: 10 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Недостаточно остатка: доступно 3, запрошено 10");
  });

  it("новое поступление попадает в остатки", async () => {
    const res = await post("/api/purchases", {
      productId: 1, warehouseId: 1, qty: 2, unitCost: 90000, occurredAt: "2026-12-08T10:00:00+03:00",
    });
    expect(res.status).toBe(201);
    const { body } = await get("/api/stock");
    expect(body.byProduct.find((p: { productName: string }) => p.productName === "Товар А")).toMatchObject({
      qty: 3,
      value: 280000,
    });
  });

  it("детализация среза и списки операций", async () => {
    const d = await get("/api/drilldown?from=2026-12-01&to=2026-12-07&productId=1&marketplaceId=1");
    expect(d.body.totals.profit).toBe(65000);
    expect((await get("/api/sales?from=2026-12-01&to=2026-12-31")).body).toHaveLength(3);
    expect((await get("/api/purchases?from=2026-12-01&to=2026-12-31")).body).toHaveLength(3);
    expect((await get("/api/reference")).body.dataRange).toEqual({ from: "2026-12-01", to: "2026-12-07" });
  });

  it("ошибки ввода — 400, а не 500", async () => {
    expect((await get("/api/report?from=2026-02-31&to=2026-03-01")).status).toBe(400);
    const unknownProduct = await post("/api/purchases", {
      productId: 999, warehouseId: 1, qty: 1, unitCost: 100, occurredAt: "2026-12-08T10:00:00+03:00",
    });
    expect(unknownProduct.status).toBe(400);
    const wrongFbo = await post("/api/sales", { ...saleB, productId: 1, marketplaceId: 2, warehouseId: 2, qty: 1 });
    expect(wrongFbo.status).toBe(400);
    expect(wrongFbo.body.error).toBe("Со склада FBO можно продавать только на его площадке");
  });

  it("ответ на запись сообщает, что пересчёт выполнен", async () => {
    const res = await post("/api/sales", { ...saleB, qty: 1 });
    expect(res.body).toMatchObject({ recalcPending: false });
  });
});
