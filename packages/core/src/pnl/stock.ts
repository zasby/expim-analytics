import type { Db } from "../db/pool.js";
import type { BusinessDate } from "./report.js";

export interface StockLayerRow {
  productId: number;
  productName: string;
  warehouseId: number;
  warehouseName: string;
  layerId: number;
  purchaseId: number;
  purchasedAt: Date;
  qty: number;
  unitCost: number;
  value: number;
}

export interface StockReport {
  asOf: BusinessDate | "now";
  layers: StockLayerRow[];
  byProduct: { productId: number; productName: string; qty: number; value: number }[];
  totalValue: number;
}

/**
 * Остатки в разрезе слоёв. Без asOf — текущие (stock_layers.qty_remaining).
 * С asOf — на конец бизнес-дня: qty_in минус списания с order_ts раньше начала следующего дня.
 */
export async function getStock(db: Db, opts: { asOf?: BusinessDate } = {}): Promise<StockReport> {
  const params: unknown[] = [];
  let remainingExpr = "l.qty_remaining";
  let filter = "";
  if (opts.asOf) {
    params.push(opts.asOf);
    const cut = "(($1::date + 1)::timestamp AT TIME ZONE 'Europe/Moscow')";
    remainingExpr = `l.qty_in - COALESCE((SELECT SUM(a.qty) FROM fifo_allocations a
                       WHERE a.product_id = l.product_id AND a.layer_id = l.id AND a.order_ts < ${cut}), 0)`;
    filter = `AND l.created_ts < ${cut}`;
  }
  const { rows } = await db.query(
    `SELECT * FROM (
       SELECT l.product_id, p.name AS product_name, l.warehouse_id, w.name AS warehouse_name,
              l.id AS layer_id, l.origin_purchase_id AS purchase_id, l.fifo_ts AS purchased_at,
              ${remainingExpr} AS qty, l.unit_cost
       FROM stock_layers l
       JOIN products p ON p.id = l.product_id
       JOIN warehouses w ON w.id = l.warehouse_id
       WHERE true ${filter}
     ) s
     WHERE qty > 0
     ORDER BY product_name, warehouse_name, purchased_at, layer_id`,
    params,
  );
  const layers: StockLayerRow[] = rows.map((r) => ({
    productId: r.product_id,
    productName: r.product_name,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name,
    layerId: r.layer_id,
    purchaseId: r.purchase_id,
    purchasedAt: r.purchased_at,
    qty: r.qty,
    unitCost: r.unit_cost,
    value: r.qty * r.unit_cost,
  }));
  const byProductMap = new Map<number, StockReport["byProduct"][number]>();
  for (const l of layers) {
    const cur = byProductMap.get(l.productId) ?? { productId: l.productId, productName: l.productName, qty: 0, value: 0 };
    cur.qty += l.qty;
    cur.value += l.value;
    byProductMap.set(l.productId, cur);
  }
  const byProduct = [...byProductMap.values()];
  return {
    asOf: opts.asOf ?? "now",
    layers,
    byProduct,
    totalValue: byProduct.reduce((s, p) => s + p.value, 0),
  };
}
