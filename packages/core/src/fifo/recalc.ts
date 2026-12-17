import type { Db } from "../db/pool.js";
import { enqueue } from "../queue/enqueue.js";
import { rebuildDailyPnl } from "../pnl/dailyPnl.js";
import { KIND_RANK, minDate, type EventKind } from "../ledger/order.js";

const PAGE_SIZE = 5000;
const FLUSH_SIZE = 5000;

interface Layer {
  id: number;
  originPurchaseId: number;
  unitCost: number;
  fifoTs: number;
  fifoId: number;
  createdEventId: number;
  remaining: number;
}

interface LedgerEvent {
  kind: EventKind;
  id: number;
  ts: Date;
  rank: number;
  qty: number;
  saleId: number | null;
  toWarehouseId: number | null;
}

/** Часть продажи, которую ещё можно вернуть: из какого слоя и сколько. */
interface Returnable {
  layerId: number | null;
  originPurchaseId: number | null;
  unitCost: number;
  qty: number;
}

interface AllocationRow {
  consumerType: "sale" | "transfer" | "return";
  consumerId: number;
  ts: Date;
  rank: number;
  orderId: number;
  layerId: number | null;
  originPurchaseId: number | null;
  qty: number;
  unitCost: number;
}

export interface RecalcStats {
  events: number;
  allocations: number;
  cascaded: number;
}

/**
 * Пересчёт пары (товар, склад) с момента fifoFrom (design D4):
 * 1) остатки слоёв на момент T восстанавливаются из распределений до T;
 * 2) распределения с order_ts >= T удаляются;
 * 3) события с order_ts >= T проводятся заново, потоково, страницами.
 * Затем пересобирается daily_pnl с бизнес-дня min(fifoFrom, pnlFrom).
 * Вызывать внутри транзакции, под advisory-локом пары.
 */
export async function recalcPair(
  db: Db,
  productId: number,
  warehouseId: number,
  fifoFrom: Date | null,
  pnlFrom: Date | null,
): Promise<RecalcStats> {
  const stats: RecalcStats = { events: 0, allocations: 0, cascaded: 0 };
  if (fifoFrom) {
    await replayTail(db, productId, warehouseId, fifoFrom, stats);
  }
  const pnlStart = minDate(fifoFrom, pnlFrom);
  if (pnlStart) await rebuildDailyPnl(db, productId, warehouseId, pnlStart);
  return stats;
}

async function replayTail(db: Db, productId: number, warehouseId: number, T: Date, stats: RecalcStats) {
  const layers = new Map<number, Layer>();
  const layersByEvent = new Map<number, Layer[]>();
  const available = new AvailableLayers();

  // 1. слои, доступные до T, с остатком на момент T
  const { rows: before } = await db.query<LayerRow & { remaining: number }>(
    `SELECT l.id, l.origin_purchase_id, l.unit_cost, l.fifo_ts, l.fifo_id, l.created_event_id,
            l.qty_in - COALESCE((
              SELECT SUM(a.qty) FROM fifo_allocations a
              WHERE a.product_id = l.product_id AND a.layer_id = l.id AND a.order_ts < $3
            ), 0) AS remaining
     FROM stock_layers l
     WHERE l.product_id = $1 AND l.warehouse_id = $2 AND l.created_ts < $3`,
    [productId, warehouseId, T],
  );
  for (const r of before) {
    const layer = toLayer(r, r.remaining);
    layers.set(layer.id, layer);
    if (layer.remaining > 0) available.insert(layer);
  }

  // слои, которые станут доступны в хвосте (поступления и приходы по перемещениям)
  const { rows: later } = await db.query<LayerRow & { qty_in: number }>(
    `SELECT id, origin_purchase_id, unit_cost, fifo_ts, fifo_id, created_event_id, qty_in
     FROM stock_layers WHERE product_id = $1 AND warehouse_id = $2 AND created_ts >= $3`,
    [productId, warehouseId, T],
  );
  for (const r of later) {
    const layer = toLayer(r, r.qty_in);
    layers.set(layer.id, layer);
    const list = layersByEvent.get(layer.createdEventId) ?? [];
    list.push(layer);
    layersByEvent.set(layer.createdEventId, list);
  }

  // 2. хвост распределений удаляем
  await db.query("DELETE FROM fifo_allocations WHERE product_id = $1 AND warehouse_id = $2 AND order_ts >= $3", [
    productId,
    warehouseId,
    T,
  ]);

  // 3. replay
  const returnables = new Map<number, Returnable[]>();
  const buffer: AllocationRow[] = [];
  const tailSales: number[] = [];
  const uncoveredSales: number[] = [];

  const flush = async () => {
    if (buffer.length) {
      await insertAllocations(db, productId, warehouseId, buffer);
      stats.allocations += buffer.length;
      buffer.length = 0;
    }
    if (tailSales.length) {
      await db.query("UPDATE sales SET uncovered = (id = ANY($2::bigint[])) WHERE id = ANY($1::bigint[])", [
        tailSales,
        uncoveredSales,
      ]);
      tailSales.length = 0;
      uncoveredSales.length = 0;
    }
  };

  const consume = (qty: number) => {
    const parts: { layer: Layer | null; qty: number }[] = [];
    let need = qty;
    while (need > 0) {
      const layer = available.first();
      if (!layer) break;
      const take = Math.min(layer.remaining, need);
      layer.remaining -= take;
      need -= take;
      parts.push({ layer, qty: take });
      if (layer.remaining === 0) available.shift();
    }
    if (need > 0) parts.push({ layer: null, qty: need });
    return parts;
  };

  for await (const e of streamEvents(db, productId, warehouseId, T)) {
    stats.events++;
    const base = { ts: e.ts, rank: e.rank, orderId: e.id };

    switch (e.kind) {
      case "purchase":
      case "transfer_in": {
        for (const layer of layersByEvent.get(e.id) ?? []) {
          if (layer.remaining > 0) available.insert(layer);
        }
        break;
      }

      case "sale": {
        const parts = consume(e.qty);
        const ret: Returnable[] = [];
        for (const p of parts) {
          const row = allocation("sale", e.id, base, p.layer, p.qty);
          buffer.push(row);
          ret.push({ layerId: row.layerId, originPurchaseId: row.originPurchaseId, unitCost: row.unitCost, qty: p.qty });
        }
        returnables.set(e.id, ret);
        tailSales.push(e.id);
        if (parts.some((p) => p.layer === null)) uncoveredSales.push(e.id);
        break;
      }

      case "transfer_out": {
        const parts = consume(e.qty);
        for (const p of parts) buffer.push(allocation("transfer", e.id, base, p.layer, p.qty));
        const changed = await syncTransferLayers(db, productId, e, parts);
        if (changed) {
          await enqueue(db, { productId, warehouseId: e.toWarehouseId!, fifoFrom: e.ts });
          stats.cascaded++;
        }
        break;
      }

      case "return": {
        const saleId = e.saleId!;
        let ret = returnables.get(saleId);
        if (!ret) {
          ret = await loadReturnable(db, productId, saleId, T);
          returnables.set(saleId, ret);
        }
        // LIFO внутри продажи: сначала возвращается то, что списано последним
        let need = e.qty;
        for (let i = ret.length - 1; i >= 0 && need > 0; i--) {
          const part = ret[i]!;
          if (part.qty <= 0) continue;
          const take = Math.min(part.qty, need);
          part.qty -= take;
          need -= take;
          const layer = part.layerId == null ? null : layers.get(part.layerId) ?? null;
          if (layer) {
            if (layer.remaining === 0) available.insert(layer);
            layer.remaining += take;
          }
          buffer.push({
            consumerType: "return",
            consumerId: e.id,
            ...base,
            layerId: part.layerId,
            originPurchaseId: part.originPurchaseId,
            qty: -take,
            unitCost: part.unitCost,
          });
        }
        break;
      }
    }

    if (buffer.length >= FLUSH_SIZE) await flush();
  }
  await flush();

  // текущий остаток слоёв — для быстрых запросов остатков
  const ids = [...layers.keys()];
  const rems = ids.map((id) => layers.get(id)!.remaining);
  if (ids.length) {
    await db.query(
      `UPDATE stock_layers l SET qty_remaining = v.rem
       FROM unnest($1::bigint[], $2::int[]) AS v(id, rem) WHERE l.id = v.id`,
      [ids, rems],
    );
  }
}

/**
 * Слои на складе назначения по ключу (transfer_id, origin_purchase_id).
 * Строки не удаляем (на них могут ссылаться распределения назначения), лишние обнуляем.
 * Возвращает true, если состав перемещения изменился.
 */
async function syncTransferLayers(
  db: Db,
  productId: number,
  e: LedgerEvent,
  parts: { layer: Layer | null; qty: number }[],
): Promise<boolean> {
  const desired = new Map<number, { layer: Layer; qty: number }>();
  for (const p of parts) {
    if (!p.layer) continue;
    const cur = desired.get(p.layer.originPurchaseId);
    if (cur) cur.qty += p.qty;
    else desired.set(p.layer.originPurchaseId, { layer: p.layer, qty: p.qty });
  }

  const { rows: existing } = await db.query<{ origin_purchase_id: number; qty_in: number; unit_cost: number }>(
    "SELECT origin_purchase_id, qty_in, unit_cost FROM stock_layers WHERE transfer_id = $1",
    [e.id],
  );
  const before = new Map(existing.map((r) => [r.origin_purchase_id, r]));

  let changed = false;
  for (const [origin, d] of desired) {
    const prev = before.get(origin);
    if (!prev || prev.qty_in !== d.qty || prev.unit_cost !== d.layer.unitCost) changed = true;
  }
  for (const [origin, prev] of before) {
    if (!desired.has(origin) && prev.qty_in !== 0) changed = true;
  }
  if (!changed) return false;

  for (const [origin, d] of desired) {
    await db.query(
      `INSERT INTO stock_layers (product_id, warehouse_id, origin_purchase_id, transfer_id, unit_cost,
                                 fifo_ts, fifo_id, created_ts, created_event_id, qty_in)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $4, $9)
       ON CONFLICT (transfer_id, origin_purchase_id) WHERE transfer_id IS NOT NULL DO UPDATE SET
         warehouse_id = EXCLUDED.warehouse_id, unit_cost = EXCLUDED.unit_cost, fifo_ts = EXCLUDED.fifo_ts,
         fifo_id = EXCLUDED.fifo_id, created_ts = EXCLUDED.created_ts, qty_in = EXCLUDED.qty_in`,
      [productId, e.toWarehouseId, origin, e.id, d.layer.unitCost, new Date(d.layer.fifoTs), d.layer.fifoId, e.ts, d.qty],
    );
  }
  const keep = [...desired.keys()];
  await db.query(
    "UPDATE stock_layers SET qty_in = 0 WHERE transfer_id = $1 AND NOT (origin_purchase_id = ANY($2::bigint[]))",
    [e.id, keep],
  );
  return true;
}

/** Что ещё можно вернуть по продаже, проведённой до T: её списания минус возвраты до T. */
async function loadReturnable(db: Db, productId: number, saleId: number, T: Date): Promise<Returnable[]> {
  const { rows } = await db.query<{ layer_id: number | null; origin_purchase_id: number | null; unit_cost: number; qty: number }>(
    `SELECT layer_id, origin_purchase_id, unit_cost, qty FROM fifo_allocations
     WHERE product_id = $1 AND consumer_type = 'sale' AND consumer_id = $2
     ORDER BY id`,
    [productId, saleId],
  );
  const ret: Returnable[] = rows.map((r) => ({
    layerId: r.layer_id,
    originPurchaseId: r.origin_purchase_id,
    unitCost: r.unit_cost,
    qty: r.qty,
  }));
  const { rows: returned } = await db.query<{ layer_id: number | null; qty: number }>(
    `SELECT a.layer_id, SUM(-a.qty) AS qty FROM fifo_allocations a
     JOIN returns r ON r.id = a.consumer_id
     WHERE a.product_id = $1 AND a.consumer_type = 'return' AND r.sale_id = $2 AND a.order_ts < $3
     GROUP BY a.layer_id`,
    [productId, saleId, T],
  );
  for (const r of returned) {
    let left = r.qty;
    for (let i = ret.length - 1; i >= 0 && left > 0; i--) {
      const part = ret[i]!;
      if (part.layerId !== r.layer_id || part.qty <= 0) continue;
      const take = Math.min(part.qty, left);
      part.qty -= take;
      left -= take;
    }
  }
  return ret;
}

async function* streamEvents(db: Db, productId: number, warehouseId: number, T: Date): AsyncGenerator<LedgerEvent> {
  // keyset-пагинация по ключу порядка: память ограничена размером страницы
  let cursor: [Date | string, number, number] = ["-infinity", -1, -1];
  for (;;) {
    const { rows } = await db.query<{
      kind: EventKind;
      id: number;
      ts: Date;
      rank: number;
      qty: number;
      sale_id: number | null;
      to_wh: number | null;
    }>(
      `SELECT * FROM (
         SELECT 'purchase' AS kind, id, occurred_at AS ts, ${KIND_RANK.purchase} AS rank, qty,
                NULL::bigint AS sale_id, NULL::bigint AS to_wh
           FROM purchases WHERE product_id = $1 AND warehouse_id = $2 AND occurred_at >= $3
         UNION ALL
         SELECT 'transfer_in', id, occurred_at, ${KIND_RANK.transfer_in}, qty, NULL, NULL
           FROM transfers WHERE product_id = $1 AND to_warehouse_id = $2 AND occurred_at >= $3
         UNION ALL
         SELECT 'return', id, occurred_at, ${KIND_RANK.return}, qty, sale_id, NULL
           FROM returns WHERE product_id = $1 AND warehouse_id = $2 AND occurred_at >= $3
         UNION ALL
         SELECT 'sale', id, occurred_at, ${KIND_RANK.sale}, qty, NULL, NULL
           FROM sales WHERE product_id = $1 AND warehouse_id = $2 AND occurred_at >= $3
         UNION ALL
         SELECT 'transfer_out', id, occurred_at, ${KIND_RANK.transfer_out}, qty, NULL, to_warehouse_id
           FROM transfers WHERE product_id = $1 AND from_warehouse_id = $2 AND occurred_at >= $3
       ) e
       WHERE (ts, rank, id) > ($4::timestamptz, $5::int, $6::bigint)
       ORDER BY ts, rank, id
       LIMIT ${PAGE_SIZE}`,
      // нижняя граница двигается за курсором: страница не пересобирает весь хвост от T заново
      [productId, warehouseId, cursor[0] === "-infinity" ? T : cursor[0], ...cursor],
    );
    for (const r of rows) {
      yield { kind: r.kind, id: r.id, ts: r.ts, rank: r.rank, qty: r.qty, saleId: r.sale_id, toWarehouseId: r.to_wh };
    }
    if (rows.length < PAGE_SIZE) return;
    const last = rows[rows.length - 1]!;
    cursor = [last.ts, last.rank, last.id];
  }
}

async function insertAllocations(db: Db, productId: number, warehouseId: number, rows: AllocationRow[]) {
  await db.query(
    `INSERT INTO fifo_allocations (product_id, warehouse_id, consumer_type, consumer_id, order_ts, order_rank,
                                   order_id, layer_id, origin_purchase_id, qty, unit_cost)
     SELECT $1, $2, * FROM unnest($3::text[], $4::bigint[], $5::timestamptz[], $6::smallint[], $7::bigint[],
                                  $8::bigint[], $9::bigint[], $10::int[], $11::bigint[])`,
    [
      productId,
      warehouseId,
      rows.map((r) => r.consumerType),
      rows.map((r) => r.consumerId),
      rows.map((r) => r.ts),
      rows.map((r) => r.rank),
      rows.map((r) => r.orderId),
      rows.map((r) => r.layerId),
      rows.map((r) => r.originPurchaseId),
      rows.map((r) => r.qty),
      rows.map((r) => r.unitCost),
    ],
  );
}

function allocation(
  consumerType: AllocationRow["consumerType"],
  consumerId: number,
  base: { ts: Date; rank: number; orderId: number },
  layer: Layer | null,
  qty: number,
): AllocationRow {
  return {
    consumerType,
    consumerId,
    ...base,
    layerId: layer?.id ?? null,
    originPurchaseId: layer?.originPurchaseId ?? null,
    qty,
    // непокрытое количество: себестоимость неизвестна, в P&L идёт как 0 с флагом uncovered
    unitCost: layer?.unitCost ?? 0,
  };
}

interface LayerRow {
  id: number;
  origin_purchase_id: number;
  unit_cost: number;
  fifo_ts: Date;
  fifo_id: number;
  created_event_id: number;
}

function toLayer(r: LayerRow, remaining: number): Layer {
  return {
    id: r.id,
    originPurchaseId: r.origin_purchase_id,
    unitCost: r.unit_cost,
    fifoTs: r.fifo_ts.getTime(),
    fifoId: r.fifo_id,
    createdEventId: r.created_event_id,
    remaining,
  };
}

/** Доступные слои с остатком > 0, упорядоченные по fifo-ключу. */
class AvailableLayers {
  private items: Layer[] = [];

  first(): Layer | undefined {
    return this.items[0];
  }

  shift(): void {
    this.items.shift();
  }

  insert(layer: Layer): void {
    let lo = 0;
    let hi = this.items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compare(this.items[mid]!, layer) < 0) lo = mid + 1;
      else hi = mid;
    }
    if (this.items[lo] === layer) return;
    this.items.splice(lo, 0, layer);
  }
}

function compare(a: Layer, b: Layer): number {
  return a.fifoTs - b.fifoTs || a.fifoId - b.fifoId || a.id - b.id;
}
