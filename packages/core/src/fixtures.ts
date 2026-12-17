import { readFileSync } from "node:fs";
import type pg from "pg";
import { withTx } from "./db/pool.js";
import { ingestEventTx, type MarketplaceEvent } from "./ledger/ingest.js";
import { recordPurchaseTx, recordTransferTx } from "./ledger/ledger.js";

export interface Fixture {
  products?: { sku: string; name: string }[];
  warehouses?: { code: string; name: string; type: "own" | "fbo"; marketplace?: string }[];
  listings?: { marketplace: string; externalId: string; sku: string }[];
  purchases?: { sku: string; warehouse: string; qty: number; unitCost: number; occurredAt: string }[];
  transfers?: { sku: string; from: string; to: string; qty: number; occurredAt: string }[];
  marketplaceEvents?: { source: string; event: MarketplaceEvent }[];
}

const FIXTURES_DIR = new URL("../../../fixtures/", import.meta.url);

export function readFixture(name: string): Fixture {
  return JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES_DIR), "utf8")) as Fixture;
}

/** Справочники фикстуры без операций (для сценариев, которые добавляют свои операции). */
export function referenceOnly(f: Fixture): Fixture {
  return { products: f.products, warehouses: f.warehouses, listings: f.listings };
}

/**
 * Загружает фикстуру: справочники напрямую, поступления и перемещения через Ledger,
 * события площадок через идемпотентную загрузку raw_events. Очередь не разбирает.
 */
export async function loadFixture(pool: pg.Pool, f: Fixture): Promise<void> {
  await withTx(pool, async (c) => {
    for (const p of f.products ?? []) {
      await c.query("INSERT INTO products (sku, name) VALUES ($1, $2) ON CONFLICT (sku) DO NOTHING", [p.sku, p.name]);
    }
    for (const w of f.warehouses ?? []) {
      await c.query(
        `INSERT INTO warehouses (code, name, type, marketplace_id)
         VALUES ($1, $2, $3, (SELECT id FROM marketplaces WHERE code = $4)) ON CONFLICT (code) DO NOTHING`,
        [w.code, w.name, w.type, w.marketplace ?? null],
      );
    }
    for (const l of f.listings ?? []) {
      await c.query(
        `INSERT INTO marketplace_listings (marketplace_id, external_id, product_id)
         VALUES ((SELECT id FROM marketplaces WHERE code = $1), $2, (SELECT id FROM products WHERE sku = $3))
         ON CONFLICT (marketplace_id, external_id) DO NOTHING`,
        [l.marketplace, l.externalId, l.sku],
      );
    }

    const product = async (sku: string) => idBy(c, "products", "sku", sku);
    const warehouse = async (code: string) => idBy(c, "warehouses", "code", code);

    for (const p of f.purchases ?? []) {
      await recordPurchaseTx(c, {
        productId: await product(p.sku),
        warehouseId: await warehouse(p.warehouse),
        qty: p.qty,
        unitCost: p.unitCost,
        occurredAt: new Date(p.occurredAt),
      });
    }
    for (const t of f.transfers ?? []) {
      await recordTransferTx(c, {
        productId: await product(t.sku),
        fromWarehouseId: await warehouse(t.from),
        toWarehouseId: await warehouse(t.to),
        qty: t.qty,
        occurredAt: new Date(t.occurredAt),
      });
    }
    for (const e of f.marketplaceEvents ?? []) {
      await ingestEventTx(c, e.source, e.event);
    }
  });
}

async function idBy(c: pg.PoolClient, table: string, column: string, value: string): Promise<number> {
  const { rows } = await c.query<{ id: number }>(`SELECT id FROM ${table} WHERE ${column} = $1`, [value]);
  if (!rows[0]) throw new Error(`${table}.${column} = ${value} not found`);
  return rows[0].id;
}
