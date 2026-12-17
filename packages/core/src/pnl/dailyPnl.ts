import type { Db } from "../db/pool.js";

/**
 * Пересборка daily_pnl пары (товар, склад) с бизнес-дня момента `from` включительно.
 * Дни раньше не трогаются. Продажи дают выручку и себестоимость в день продажи,
 * возвраты уменьшают их в день возврата, расходы раскладываются по типам.
 */
export async function rebuildDailyPnl(db: Db, productId: number, warehouseId: number, from: Date): Promise<void> {
  // отдельным запросом: DELETE в CTE не виден INSERT того же запроса (общий снимок)
  await db.query("DELETE FROM daily_pnl WHERE product_id = $1 AND warehouse_id = $2 AND day >= business_day($3)", [
    productId,
    warehouseId,
    from,
  ]);
  await db.query(
    `WITH bounds AS (
       SELECT (business_day($3)::timestamp AT TIME ZONE 'Europe/Moscow') AS ts_from
     ),
     facts AS (
       SELECT business_day(s.occurred_at) AS day, s.marketplace_id,
              s.qty, s.qty * s.unit_price AS revenue,
              COALESCE(a.cogs, 0) AS cogs, COALESCE(a.uncovered, 0) AS uncovered_qty,
              0::bigint AS commission, 0::bigint AS logistics, 0::bigint AS ads
       FROM sales s
       LEFT JOIN LATERAL (
         SELECT SUM(qty * unit_cost) AS cogs, SUM(qty) FILTER (WHERE layer_id IS NULL) AS uncovered
         FROM fifo_allocations
         WHERE product_id = $1 AND consumer_type = 'sale' AND consumer_id = s.id
       ) a ON true
       WHERE s.product_id = $1 AND s.warehouse_id = $2 AND s.occurred_at >= (SELECT ts_from FROM bounds)

       UNION ALL
       SELECT business_day(r.occurred_at), s.marketplace_id,
              -r.qty, -r.qty * s.unit_price,
              COALESCE(a.cogs, 0), COALESCE(a.uncovered, 0),
              0, 0, 0
       FROM returns r
       JOIN sales s ON s.id = r.sale_id
       LEFT JOIN LATERAL (
         SELECT SUM(qty * unit_cost) AS cogs, SUM(qty) FILTER (WHERE layer_id IS NULL) AS uncovered
         FROM fifo_allocations
         WHERE product_id = $1 AND consumer_type = 'return' AND consumer_id = r.id
       ) a ON true
       WHERE r.product_id = $1 AND r.warehouse_id = $2 AND r.occurred_at >= (SELECT ts_from FROM bounds)

       UNION ALL
       SELECT business_day(e.occurred_at), e.marketplace_id, 0, 0, 0, 0,
              CASE WHEN e.type = 'commission' THEN e.amount ELSE 0 END,
              CASE WHEN e.type = 'logistics' THEN e.amount ELSE 0 END,
              CASE WHEN e.type = 'ads' THEN e.amount ELSE 0 END
       FROM expenses e
       WHERE e.product_id = $1 AND e.warehouse_id = $2 AND e.occurred_at >= (SELECT ts_from FROM bounds)
     )
     INSERT INTO daily_pnl (day, product_id, marketplace_id, warehouse_id, qty, revenue, cogs,
                            commission, logistics, ads, uncovered_qty)
     SELECT day, $1, marketplace_id, $2, SUM(qty), SUM(revenue), SUM(cogs),
            SUM(commission), SUM(logistics), SUM(ads), SUM(uncovered_qty)
     FROM facts
     GROUP BY day, marketplace_id`,
    [productId, warehouseId, from],
  );
}
