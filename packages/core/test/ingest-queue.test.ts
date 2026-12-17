import { describe, expect, it } from "vitest";
import { claim, processClaimed } from "../src/queue/worker.js";
import { drainQueue, enqueue, getPnlReport, ingestEvent } from "../src/index.js";
import { at, id, loadAssignment, pool, queueRows, rub, saleByExternal, saleCost, useCleanDb } from "./helpers.js";

useCleanDb();

const posting1 = {
  kind: "sale" as const,
  externalId: "posting-1",
  sku: "OZ-A-001",
  qty: 2,
  unitPrice: rub(1500),
  occurredAt: "2026-12-05T12:00:00+03:00",
};

describe("загрузка событий площадок", () => {
  it("повторная доставка того же события ничего не меняет", async () => {
    await loadAssignment();
    expect(await ingestEvent(pool, "ozon", posting1)).toBe("unchanged");
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM sales");
    expect(rows[0].n).toBe(3);
    expect(await queueRows()).toEqual([]);
  });

  it("исправленное событие обновляет продажу и помечает пересчёт с MIN(старый, новый)", async () => {
    await loadAssignment();
    expect(await ingestEvent(pool, "ozon", { ...posting1, occurredAt: "2026-12-03T12:00:00+03:00" })).toBe("updated");
    const q = await queueRows();
    expect(q).toHaveLength(1);
    expect(q[0].fifo_dirty_from).toEqual(at("03.12"));

    await drainQueue(pool);
    // 03.12 12:00: доступны обе партии, FIFO тот же
    expect((await saleCost(await saleByExternal("posting-1"))).cost).toBe(rub(1800));
  });

  it("событие с неизвестным идентификатором не попадает в учёт", async () => {
    await loadAssignment();
    expect(await ingestEvent(pool, "wb", { ...posting1, externalId: "srid-x", sku: "999" })).toBe("unmapped");
    const { rows } = await pool.query("SELECT status FROM raw_events WHERE external_id = 'srid-x'");
    expect(rows[0].status).toBe("unmapped");
    const { rows: s } = await pool.query("SELECT count(*)::int AS n FROM sales");
    expect(s[0].n).toBe(3);
  });
});

describe("очередь пересчёта", () => {
  it("пометки по одной паре схлопываются по минимальной дате", async () => {
    await loadAssignment();
    const mark = { productId: await id("products", "A"), warehouseId: await id("warehouses", "own") };
    await enqueue(pool, { ...mark, fifoFrom: at("06.12") });
    await enqueue(pool, { ...mark, fifoFrom: at("03.12") });
    await enqueue(pool, { ...mark, fifoFrom: at("05.12") });
    const q = await queueRows();
    expect(q).toHaveLength(1);
    expect(q[0].fifo_dirty_from).toEqual(at("03.12"));
    expect((await drainQueue(pool)).pairs).toBe(1);
  });

  it("пометка во время обработки оставляет пару в очереди", async () => {
    await loadAssignment();
    const mark = { productId: await id("products", "A"), warehouseId: await id("warehouses", "own") };
    await enqueue(pool, { ...mark, fifoFrom: at("05.12") });
    const job = await claim(pool);
    expect(job).not.toBeNull();
    expect(await claim(pool)).toBeNull(); // аренда: второй обработчик пару не возьмёт

    await enqueue(pool, { ...mark, fifoFrom: at("06.12") }); // пришло, пока идёт пересчёт
    await processClaimed(pool, job!);

    const q = await queueRows();
    expect(q).toHaveLength(1);
    expect(q[0].locked_until).toBeNull();
    expect((await drainQueue(pool)).pairs).toBe(1);
    expect(await queueRows()).toEqual([]);
  });

  it("отчёт помечен неактуальным, пока по периоду есть пересчёт", async () => {
    await loadAssignment();
    await enqueue(pool, {
      productId: await id("products", "A"),
      warehouseId: await id("warehouses", "own"),
      fifoFrom: at("04.12"),
    });
    const report = await getPnlReport(pool, { from: "2026-12-01", to: "2026-12-07" });
    expect(report.freshness).toEqual({ stale: true, products: [{ productId: await id("products", "A"), productName: "Товар А" }] });
    const before = await getPnlReport(pool, { from: "2026-12-01", to: "2026-12-03" });
    expect(before.freshness.stale).toBe(false);
  });
});
