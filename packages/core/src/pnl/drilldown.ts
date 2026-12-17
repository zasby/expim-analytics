import type { Db } from "../db/pool.js";
import type { BusinessDate } from "./report.js";

export interface AllocationDetail {
  purchaseId: number | null;
  purchasedAt: Date | null;
  warehouseName: string;
  qty: number;
  unitCost: number;
  cost: number;
  uncovered: boolean;
}

export interface OperationDetail {
  type: "sale" | "return";
  id: number;
  saleId: number;
  occurredAt: Date;
  marketplaceName: string;
  warehouseName: string;
  qty: number;
  unitPrice: number;
  revenue: number;
  cogs: number;
  allocations: AllocationDetail[];
}

export interface ExpenseDetail {
  id: number;
  saleId: number | null;
  occurredAt: Date;
  type: "commission" | "logistics" | "ads";
  amount: number;
}

export interface Drilldown {
  operations: OperationDetail[];
  expenses: ExpenseDetail[];
  totals: { revenue: number; cogs: number; expenses: number; profit: number };
}

export interface DrilldownFilter {
  from: BusinessDate;
  to: BusinessDate;
  productId?: number;
  marketplaceId?: number;
}

/** Условие «момент операции внутри бизнес-периода [$1, $2]» для таблицы с алиасом t. */
const period = (t: string) =>
  `${t}.occurred_at >= ($1::date::timestamp AT TIME ZONE 'Europe/Moscow')
   AND ${t}.occurred_at < (($2::date + 1)::timestamp AT TIME ZONE 'Europe/Moscow')`;

/**
 * Раскрывает показатель среза до исходных операций: продажи и возвраты периода,
 * их списания по слоям (с поступлением-источником) и расходы. Итог совпадает с отчётом.
 */
export async function getDrilldown(db: Db, f: DrilldownFilter): Promise<Drilldown> {
  const params = [f.from, f.to, f.productId ?? null, f.marketplaceId ?? null];
  const slice = "($3::bigint IS NULL OR x.product_id = $3) AND ($4::smallint IS NULL OR x.marketplace_id = $4)";

  const { rows: ops } = await db.query(
    `SELECT x.*, m.name AS marketplace_name, w.name AS warehouse_name FROM (
       SELECT 'sale' AS type, s.id, s.id AS sale_id, s.occurred_at, s.product_id, s.marketplace_id,
              s.warehouse_id, s.qty, s.unit_price
       FROM sales s WHERE ${period("s")}
       UNION ALL
       SELECT 'return', r.id, r.sale_id, r.occurred_at, s.product_id, s.marketplace_id,
              r.warehouse_id, -r.qty, s.unit_price
       FROM returns r JOIN sales s ON s.id = r.sale_id
       WHERE ${period("r")}
     ) x
     JOIN marketplaces m ON m.id = x.marketplace_id
     JOIN warehouses w ON w.id = x.warehouse_id
     WHERE ${slice}
     ORDER BY x.occurred_at, x.id`,
    params,
  );

  const allocationsByOp = new Map<string, AllocationDetail[]>();
  if (ops.length) {
    const { rows: allocs } = await db.query(
      `SELECT a.consumer_type, a.consumer_id, a.origin_purchase_id, a.qty, a.unit_cost, a.layer_id,
              pu.occurred_at AS purchased_at, w.name AS warehouse_name
       FROM fifo_allocations a
       LEFT JOIN purchases pu ON pu.id = a.origin_purchase_id
       LEFT JOIN warehouses w ON w.id = pu.warehouse_id
       WHERE a.product_id = ANY($1::bigint[]) AND (a.consumer_type, a.consumer_id) IN (
         SELECT * FROM unnest($2::text[], $3::bigint[])
       )
       ORDER BY a.id`,
      [[...new Set(ops.map((o) => o.product_id))], ops.map((o) => o.type), ops.map((o) => o.id)],
    );
    for (const a of allocs) {
      const key = `${a.consumer_type}:${a.consumer_id}`;
      const list = allocationsByOp.get(key) ?? [];
      list.push({
        purchaseId: a.origin_purchase_id,
        purchasedAt: a.purchased_at,
        warehouseName: a.warehouse_name ?? "—",
        qty: a.qty,
        unitCost: a.unit_cost,
        cost: a.qty * a.unit_cost,
        uncovered: a.layer_id == null,
      });
      allocationsByOp.set(key, list);
    }
  }

  const operations: OperationDetail[] = ops.map((o) => {
    const allocations = allocationsByOp.get(`${o.type}:${o.id}`) ?? [];
    return {
      type: o.type,
      id: o.id,
      saleId: o.sale_id,
      occurredAt: o.occurred_at,
      marketplaceName: o.marketplace_name,
      warehouseName: o.warehouse_name,
      qty: o.qty,
      unitPrice: o.unit_price,
      revenue: o.qty * o.unit_price,
      cogs: allocations.reduce((s, a) => s + a.cost, 0),
      allocations,
    };
  });

  const { rows: exp } = await db.query(
    `SELECT x.id, x.sale_id, x.occurred_at, x.type, x.amount FROM expenses x
     WHERE ${period("x")} AND ${slice}
     ORDER BY x.occurred_at, x.id`,
    params,
  );
  const expenses: ExpenseDetail[] = exp.map((e) => ({
    id: e.id,
    saleId: e.sale_id,
    occurredAt: e.occurred_at,
    type: e.type,
    amount: e.amount,
  }));

  const revenue = operations.reduce((s, o) => s + o.revenue, 0);
  const cogs = operations.reduce((s, o) => s + o.cogs, 0);
  const expensesTotal = expenses.reduce((s, e) => s + e.amount, 0);
  return {
    operations,
    expenses,
    totals: { revenue, cogs, expenses: expensesTotal, profit: revenue - cogs - expensesTotal },
  };
}
