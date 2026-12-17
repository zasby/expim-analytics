import type { Db } from "../db/pool.js";
import type { BusinessDate } from "./report.js";

export interface DailyPoint {
  day: BusinessDate;
  revenue: number;
  cogs: number;
  expenses: number;
  profit: number;
}

/** Выручка, себестоимость, расходы и прибыль по каждому дню периода (дни без операций — нули). */
export async function getDailySeries(db: Db, period: { from: BusinessDate; to: BusinessDate }): Promise<DailyPoint[]> {
  const { rows } = await db.query(
    `SELECT to_char(g.day, 'YYYY-MM-DD') AS day,
            COALESCE(SUM(d.revenue), 0) AS revenue,
            COALESCE(SUM(d.cogs), 0) AS cogs,
            COALESCE(SUM(d.commission + d.logistics + d.ads), 0) AS expenses
     FROM generate_series($1::date, $2::date, interval '1 day') AS g(day)
     LEFT JOIN daily_pnl d ON d.day = g.day::date
     GROUP BY g.day
     ORDER BY g.day`,
    [period.from, period.to],
  );
  return rows.map((r) => ({
    day: r.day,
    revenue: r.revenue,
    cogs: r.cogs,
    expenses: r.expenses,
    profit: r.revenue - r.cogs - r.expenses,
  }));
}

export interface PurchaseListItem {
  id: number;
  occurredAt: Date;
  productId: number;
  productName: string;
  warehouseName: string;
  qty: number;
  unitCost: number;
  amount: number;
}

const PERIOD = (t: string) =>
  `${t}.occurred_at >= ($1::date::timestamp AT TIME ZONE 'Europe/Moscow')
   AND ${t}.occurred_at < (($2::date + 1)::timestamp AT TIME ZONE 'Europe/Moscow')`;

export async function listPurchases(db: Db, period: { from: BusinessDate; to: BusinessDate }): Promise<PurchaseListItem[]> {
  const { rows } = await db.query(
    `SELECT pu.id, pu.occurred_at, pu.product_id, p.name AS product_name, w.name AS warehouse_name,
            pu.qty, pu.unit_cost
     FROM purchases pu
     JOIN products p ON p.id = pu.product_id
     JOIN warehouses w ON w.id = pu.warehouse_id
     WHERE ${PERIOD("pu")}
     ORDER BY pu.occurred_at DESC, pu.id DESC`,
    [period.from, period.to],
  );
  return rows.map((r) => ({
    id: r.id,
    occurredAt: r.occurred_at,
    productId: r.product_id,
    productName: r.product_name,
    warehouseName: r.warehouse_name,
    qty: r.qty,
    unitCost: r.unit_cost,
    amount: r.qty * r.unit_cost,
  }));
}

export interface SaleListItem {
  id: number;
  occurredAt: Date;
  productId: number;
  productName: string;
  marketplaceId: number;
  marketplaceName: string;
  warehouseName: string;
  qty: number;
  unitPrice: number;
  revenue: number;
  cogs: number;
  expenses: number;
  profit: number;
  uncovered: boolean;
}

/** Продажи периода с себестоимостью по FIFO, привязанными расходами и прибылью каждой продажи. */
export async function listSales(db: Db, period: { from: BusinessDate; to: BusinessDate }): Promise<SaleListItem[]> {
  const { rows } = await db.query(
    `SELECT s.id, s.occurred_at, s.product_id, p.name AS product_name, s.marketplace_id, m.name AS marketplace_name,
            w.name AS warehouse_name, s.qty, s.unit_price, s.uncovered,
            COALESCE((SELECT SUM(a.qty * a.unit_cost) FROM fifo_allocations a
                      WHERE a.product_id = s.product_id AND a.consumer_type = 'sale' AND a.consumer_id = s.id), 0) AS cogs,
            COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.sale_id = s.id), 0) AS expenses
     FROM sales s
     JOIN products p ON p.id = s.product_id
     JOIN marketplaces m ON m.id = s.marketplace_id
     JOIN warehouses w ON w.id = s.warehouse_id
     WHERE ${PERIOD("s")}
     ORDER BY s.occurred_at DESC, s.id DESC`,
    [period.from, period.to],
  );
  return rows.map((r) => {
    const revenue = r.qty * r.unit_price;
    return {
      id: r.id,
      occurredAt: r.occurred_at,
      productId: r.product_id,
      productName: r.product_name,
      marketplaceId: r.marketplace_id,
      marketplaceName: r.marketplace_name,
      warehouseName: r.warehouse_name,
      qty: r.qty,
      unitPrice: r.unit_price,
      revenue,
      cogs: r.cogs,
      expenses: r.expenses,
      profit: revenue - r.cogs - r.expenses,
      uncovered: r.uncovered,
    };
  });
}

export interface Reference {
  products: { id: number; sku: string; name: string }[];
  marketplaces: { id: number; code: string; name: string }[];
  warehouses: { id: number; code: string; name: string; type: "own" | "fbo"; marketplaceId: number | null }[];
  /** Диапазон бизнес-дат, в котором есть операции (для пресета периода по умолчанию). */
  dataRange: { from: BusinessDate | null; to: BusinessDate | null };
}

export async function getReference(db: Db): Promise<Reference> {
  const [products, marketplaces, warehouses, range] = await Promise.all([
    db.query("SELECT id, sku, name FROM products ORDER BY name"),
    db.query("SELECT id, code, name FROM marketplaces ORDER BY id"),
    db.query("SELECT id, code, name, type, marketplace_id FROM warehouses ORDER BY id"),
    db.query(
      `SELECT to_char(business_day(MIN(ts)), 'YYYY-MM-DD') AS from, to_char(business_day(MAX(ts)), 'YYYY-MM-DD') AS to
       FROM (SELECT occurred_at AS ts FROM purchases UNION ALL SELECT occurred_at FROM sales) t`,
    ),
  ]);
  return {
    products: products.rows,
    marketplaces: marketplaces.rows,
    warehouses: warehouses.rows.map((w) => ({
      id: w.id,
      code: w.code,
      name: w.name,
      type: w.type,
      marketplaceId: w.marketplace_id,
    })),
    dataRange: { from: range.rows[0]?.from ?? null, to: range.rows[0]?.to ?? null },
  };
}
