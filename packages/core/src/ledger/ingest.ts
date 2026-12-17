import type pg from "pg";
import { withTx, type Db } from "../db/tx.js";
import {
  recordExpenseTx,
  recordSaleTx,
  updateExpenseTx,
  updateSaleTx,
  ValidationError,
  type ExpenseType,
} from "./ledger.js";

/** Формат событий, который отдаёт адаптер площадки (мок API Ozon/WB). */
export type MarketplaceEvent =
  | {
      kind: "sale";
      externalId: string; // posting / srid
      sku: string; // offer_id / nmID
      qty: number;
      unitPrice: number; // копейки
      occurredAt: string; // ISO
      warehouseCode?: string; // по умолчанию — свой склад (FBS)
    }
  | {
      kind: "expense";
      externalId: string;
      sku: string;
      saleExternalId?: string;
      type: ExpenseType;
      amount: number;
      occurredAt: string;
    };

export type IngestResult = "created" | "updated" | "unchanged" | "unmapped";

const DEFAULT_WAREHOUSE = "own";

/**
 * Идемпотентная загрузка события площадки:
 * то же содержимое — ничего не делаем; изменённое — обновляем нормализованную операцию
 * (Ledger сам пометит пересчёт с MIN(старый, новый момент)).
 */
export async function ingestEvent(pool: pg.Pool, source: string, event: MarketplaceEvent): Promise<IngestResult> {
  return withTx(pool, (c) => ingestEventTx(c, source, event));
}

export async function ingestEventTx(db: Db, source: string, event: MarketplaceEvent): Promise<IngestResult> {
  const { rows: h } = await db.query<{ hash: string }>("SELECT md5($1) AS hash", [stablePayload(event)]);
  const hash = h[0]!.hash;
  // Лок по ключу события до проверки «есть ли уже»: FOR UPDATE по ещё не существующей строке
  // ничего не блокирует, и две параллельные доставки создали бы две операции.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 1))", [source, event.externalId]);
  const { rows: existing } = await db.query<{
    id: number;
    payload_hash: string;
    status: string;
    normalized_id: number | null;
  }>("SELECT id, payload_hash, status, normalized_id FROM raw_events WHERE source = $1 AND external_id = $2 FOR UPDATE", [
    source,
    event.externalId,
  ]);
  const prev = existing[0];
  if (prev && prev.payload_hash === hash && prev.status === "applied") return "unchanged";

  const marketplaceId = await marketplaceIdBySource(db, source);
  const productId = await productByListing(db, marketplaceId, event.sku);

  if (productId == null) {
    // связь с уже созданной операцией сохраняем: после появления листинга событие обновит её, а не создаст вторую
    await upsertRaw(db, source, event, hash, "unmapped", prev?.normalized_id != null ? tableOf(event) : null, prev?.normalized_id ?? null);
    return "unmapped";
  }

  const occurredAt = new Date(event.occurredAt);
  let table: string;
  let normalizedId: number;

  if (event.kind === "sale") {
    table = "sales";
    const warehouseId = await warehouseByCode(db, event.warehouseCode ?? DEFAULT_WAREHOUSE);
    const fields = { marketplaceId, warehouseId, qty: event.qty, unitPrice: event.unitPrice, occurredAt };
    if (prev?.normalized_id != null) {
      normalizedId = prev.normalized_id;
      await updateSaleTx(db, normalizedId, fields);
    } else {
      normalizedId = await recordSaleTx(db, { ...fields, productId });
    }
  } else {
    table = "expenses";
    if (prev?.normalized_id != null) {
      normalizedId = prev.normalized_id;
      await updateExpenseTx(db, normalizedId, { amount: event.amount, occurredAt });
    } else {
      const saleId = event.saleExternalId ? await saleByExternalId(db, source, event.saleExternalId) : null;
      const warehouseId = saleId == null ? await warehouseByCode(db, DEFAULT_WAREHOUSE) : undefined;
      normalizedId = await recordExpenseTx(db, {
        marketplaceId,
        productId,
        type: event.type,
        amount: event.amount,
        occurredAt,
        saleId,
        warehouseId,
      });
    }
  }

  await upsertRaw(db, source, event, hash, "applied", table, normalizedId);
  return prev ? "updated" : "created";
}

const tableOf = (event: MarketplaceEvent) => (event.kind === "sale" ? "sales" : "expenses");

/** Стабильное представление события (ключи по алфавиту); хэш от него считает Postgres (md5) — без node:crypto. */
function stablePayload(event: MarketplaceEvent): string {
  return JSON.stringify(event, Object.keys(event).sort());
}

async function upsertRaw(
  db: Db,
  source: string,
  event: MarketplaceEvent,
  hash: string,
  status: "applied" | "unmapped",
  table: string | null,
  normalizedId: number | null,
): Promise<void> {
  await db.query(
    `INSERT INTO raw_events (source, external_id, kind, payload, payload_hash, status, normalized_table, normalized_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (source, external_id) DO UPDATE SET
       payload = EXCLUDED.payload, payload_hash = EXCLUDED.payload_hash, status = EXCLUDED.status,
       normalized_table = EXCLUDED.normalized_table, normalized_id = EXCLUDED.normalized_id, updated_at = now()`,
    [source, event.externalId, event.kind, JSON.stringify(event), hash, status, table, normalizedId],
  );
}

async function marketplaceIdBySource(db: Db, source: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>("SELECT id FROM marketplaces WHERE code = $1", [source]);
  if (!rows[0]) throw new ValidationError(`Unknown marketplace source: ${source}`);
  return rows[0].id;
}

async function productByListing(db: Db, marketplaceId: number, sku: string): Promise<number | null> {
  const { rows } = await db.query<{ product_id: number }>(
    "SELECT product_id FROM marketplace_listings WHERE marketplace_id = $1 AND external_id = $2",
    [marketplaceId, sku],
  );
  return rows[0]?.product_id ?? null;
}

async function warehouseByCode(db: Db, code: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>("SELECT id FROM warehouses WHERE code = $1", [code]);
  if (!rows[0]) throw new ValidationError(`Unknown warehouse: ${code}`);
  return rows[0].id;
}

async function saleByExternalId(db: Db, source: string, externalId: string): Promise<number | null> {
  const { rows } = await db.query<{ normalized_id: number }>(
    "SELECT normalized_id FROM raw_events WHERE source = $1 AND external_id = $2 AND normalized_table = 'sales'",
    [source, externalId],
  );
  return rows[0]?.normalized_id ?? null;
}
