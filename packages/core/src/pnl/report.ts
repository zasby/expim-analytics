import { readFileSync } from "node:fs";
import type { Db } from "../db/pool.js";

export const PNL_REPORT_SQL = readFileSync(new URL("../../sql/pnl_report.sql", import.meta.url), "utf8");

/** Бизнес-дата YYYY-MM-DD (Europe/Moscow). */
export type BusinessDate = string;

export interface PnlRow {
  level: "product_marketplace" | "product" | "marketplace" | "total";
  productId: number | null;
  productName: string | null;
  marketplaceId: number | null;
  marketplaceName: string | null;
  qty: number;
  revenue: number;
  cogs: number;
  commission: number;
  logistics: number;
  ads: number;
  expenses: number;
  grossProfit: number;
  profit: number;
  marginPct: number | null;
  uncoveredQty: number;
}

export interface Freshness {
  /** true — по периоду ещё идёт пересчёт, цифры могут измениться. */
  stale: boolean;
  products: { productId: number; productName: string }[];
}

export interface PnlReport {
  from: BusinessDate;
  to: BusinessDate;
  rows: PnlRow[];
  total: PnlRow | null;
  freshness: Freshness;
}

export async function getPnlReport(db: Db, period: { from: BusinessDate; to: BusinessDate }): Promise<PnlReport> {
  const { rows } = await db.query(PNL_REPORT_SQL, [period.from, period.to]);
  const mapped: PnlRow[] = rows.map((r) => ({
    level: r.level,
    productId: r.product_id,
    productName: r.product_name,
    marketplaceId: r.marketplace_id,
    marketplaceName: r.marketplace_name,
    qty: r.qty ?? 0,
    revenue: r.revenue ?? 0,
    cogs: r.cogs ?? 0,
    commission: r.commission ?? 0,
    logistics: r.logistics ?? 0,
    ads: r.ads ?? 0,
    expenses: r.expenses ?? 0,
    grossProfit: r.gross_profit ?? 0,
    profit: r.profit ?? 0,
    marginPct: r.margin_pct,
    uncoveredQty: r.uncovered_qty ?? 0,
  }));
  return {
    ...period,
    rows: mapped,
    total: mapped.find((r) => r.level === "total") ?? null,
    freshness: await getFreshness(db, period.to),
  };
}

/** Пары в очереди, чья грязная дата не позже конца периода, делают отчёт неактуальным. */
export async function getFreshness(db: Db, to: BusinessDate): Promise<Freshness> {
  const { rows } = await db.query<{ product_id: number; name: string }>(
    `SELECT DISTINCT q.product_id, p.name FROM recalc_queue q JOIN products p ON p.id = q.product_id
     WHERE LEAST(q.fifo_dirty_from, q.pnl_dirty_from)
           < (($1::date + 1)::timestamp AT TIME ZONE 'Europe/Moscow')
     ORDER BY p.name`,
    [to],
  );
  return { stale: rows.length > 0, products: rows.map((r) => ({ productId: r.product_id, productName: r.name })) };
}
