import { PGlite } from "@electric-sql/pglite";
import type pg from "pg";
import {
  drainQueue,
  getDailySeries,
  getDrilldown,
  getPnlReport,
  getReference,
  getStock,
  Ledger,
  listPurchases,
  listSales,
  loadFixture,
  ValidationError,
  type Fixture,
} from "@expim/core/browser";
import assignment from "../../../../fixtures/assignment.json";
import { createPglitePool, PGLITE_PARSERS } from "./pglitePool";

/**
 * Демо-режим (GitHub Pages): вместо HTTP API в браузере работает то же ядро поверх PGlite —
 * настоящего Postgres в WASM. Те же миграции, те же SQL-запросы, тот же контракт /api/*.
 * Данные хранятся в IndexedDB этого браузера; «Сбросить демо» возвращает данные задания.
 */
const migrations = import.meta.glob<string>("../../../../packages/core/migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

const DB_NAME = "idb://expim-demo";
let ready: Promise<{ db: PGlite; pool: pg.Pool; ledger: Ledger }> | null = null;

function boot() {
  ready ??= (async () => {
    // relaxedDurability: запись в IndexedDB не блокирует запросы — для демо это заметно быстрее
    const db = await PGlite.create(DB_NAME, { parsers: PGLITE_PARSERS, relaxedDurability: true });
    await db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)");
    const applied = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    for (const path of Object.keys(migrations).sort()) {
      const name = path.split("/").pop()!;
      if (applied.has(name)) continue;
      await db.transaction(async (tx) => {
        await tx.exec(migrations[path]!);
        await tx.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
      });
    }
    const pool = createPglitePool(db);
    const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM products");
    if (rows[0]!.n === 0) {
      await loadFixture(pool, assignment as Fixture);
      await drainQueue(pool);
    }
    return { db, pool, ledger: new Ledger(pool) };
  })();
  return ready;
}

/** Удаляет демо-базу этого браузера; при следующем запросе она создаётся заново из данных задания. */
export async function resetDemo(): Promise<void> {
  const current = ready;
  ready = null;
  // пока PGlite держит базу открытой, IndexedDB её не удалит (onblocked) — сначала закрываем
  if (current) await (await current).db.close();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase("/pglite/expim-demo");
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function period(q: URLSearchParams) {
  const from = q.get("from") ?? "";
  const to = q.get("to") ?? "";
  if (!DATE.test(from) || !DATE.test(to)) throw new ValidationError("Период: даты в формате YYYY-MM-DD");
  if (from > to) throw new ValidationError("Начало периода позже конца");
  return { from, to };
}

const int = (v: unknown, name: string, min = 1) => {
  if (!Number.isInteger(v) || (v as number) < min) throw new ValidationError(`Некорректное поле ${name}`);
  return v as number;
};

const timestamp = (v: unknown) => {
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new ValidationError("Некорректная дата");
  return d;
};

/** Ошибки Postgres из-за входных данных — как 400 у серверного API. */
const PG_CLIENT_ERRORS: Record<string, string> = {
  "22007": "Некорректная дата",
  "22008": "Некорректная дата",
  "22P02": "Некорректное значение параметра",
  "23503": "Товар, склад или площадка не найдены",
  "23514": "Значение не проходит проверку",
};

/** Обработчик запросов /api/* в браузере. Возвращает [статус, тело] как серверный API. */
export async function handleDemoRequest(url: string, init?: RequestInit): Promise<[number, unknown]> {
  const { pool, ledger } = await boot();
  const u = new URL(url, "http://demo");
  const q = u.searchParams;
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : {};

  try {
    switch (`${method} ${u.pathname}`) {
      case "GET /api/reference":
        return [200, await getReference(pool)];
      case "GET /api/report":
        return [200, await getPnlReport(pool, period(q))];
      case "GET /api/daily":
        return [200, await getDailySeries(pool, period(q))];
      case "GET /api/stock": {
        const asOf = q.get("asOf") ?? undefined;
        if (asOf && !DATE.test(asOf)) throw new ValidationError("Некорректная дата");
        return [200, await getStock(pool, { asOf })];
      }
      case "GET /api/drilldown": {
        const productId = q.get("productId");
        const marketplaceId = q.get("marketplaceId");
        return [
          200,
          await getDrilldown(pool, {
            ...period(q),
            productId: productId ? Number(productId) : undefined,
            marketplaceId: marketplaceId ? Number(marketplaceId) : undefined,
          }),
        ];
      }
      case "GET /api/purchases":
        return [200, await listPurchases(pool, period(q))];
      case "GET /api/sales":
        return [200, await listSales(pool, period(q))];
      case "POST /api/purchases": {
        const id = await ledger.recordPurchase({
          productId: int(body.productId, "productId"),
          warehouseId: int(body.warehouseId, "warehouseId"),
          qty: int(body.qty, "qty"),
          unitCost: int(body.unitCost, "unitCost", 0),
          occurredAt: timestamp(body.occurredAt),
        });
        await drainQueue(pool);
        return [201, { id, recalcPending: false }];
      }
      case "POST /api/sales": {
        await drainQueue(pool);
        const id = await ledger.recordSale(
          {
            marketplaceId: int(body.marketplaceId, "marketplaceId"),
            productId: int(body.productId, "productId"),
            warehouseId: int(body.warehouseId, "warehouseId"),
            qty: int(body.qty, "qty"),
            unitPrice: int(body.unitPrice, "unitPrice", 0),
            occurredAt: timestamp(body.occurredAt),
          },
          { validateStock: true },
        );
        await drainQueue(pool);
        return [201, { id, recalcPending: false }];
      }
      default:
        return [404, { error: "Не найдено" }];
    }
  } catch (err) {
    if (err instanceof ValidationError) return [400, { error: err.message }];
    const code = (err as { code?: string }).code;
    if (code && PG_CLIENT_ERRORS[code]) return [400, { error: PG_CLIENT_ERRORS[code] }];
    console.error(err);
    return [500, { error: "Внутренняя ошибка" }];
  }
}
