-- Отчёт P&L за период [$1, $2] (бизнес-даты включительно).
-- Читает только агрегат daily_pnl: стоимость зависит от числа дней и срезов, а не от числа операций.
-- Уровни: product_marketplace — товар на площадке, product — товар по всем площадкам,
-- marketplace — площадка по всем товарам, total — итого. Деньги — в копейках.

WITH agg AS (
  SELECT
    d.product_id,
    d.marketplace_id,
    GROUPING(d.product_id)     AS g_product,
    GROUPING(d.marketplace_id) AS g_marketplace,
    SUM(d.qty)           AS qty,
    SUM(d.revenue)       AS revenue,
    SUM(d.cogs)          AS cogs,
    SUM(d.commission)    AS commission,
    SUM(d.logistics)     AS logistics,
    SUM(d.ads)           AS ads,
    SUM(d.uncovered_qty) AS uncovered_qty
  FROM daily_pnl d
  WHERE d.day BETWEEN $1::date AND $2::date
  GROUP BY GROUPING SETS ((d.product_id, d.marketplace_id), (d.product_id), (d.marketplace_id), ())
)
SELECT
  CASE
    WHEN g_product = 0 AND g_marketplace = 0 THEN 'product_marketplace'
    WHEN g_product = 0 THEN 'product'
    WHEN g_marketplace = 0 THEN 'marketplace'
    ELSE 'total'
  END AS level,
  a.product_id,
  p.name AS product_name,
  a.marketplace_id,
  m.name AS marketplace_name,
  a.qty,
  a.revenue,
  a.cogs,
  a.commission,
  a.logistics,
  a.ads,
  a.commission + a.logistics + a.ads                       AS expenses,
  a.revenue - a.cogs                                        AS gross_profit,
  a.revenue - a.cogs - a.commission - a.logistics - a.ads  AS profit,
  ROUND((a.revenue - a.cogs - a.commission - a.logistics - a.ads)::numeric * 100
        / NULLIF(a.revenue, 0), 1)                          AS margin_pct,
  a.uncovered_qty
FROM agg a
LEFT JOIN products p ON p.id = a.product_id
LEFT JOIN marketplaces m ON m.id = a.marketplace_id
ORDER BY
  CASE WHEN g_product = 0 AND g_marketplace = 0 THEN 0 WHEN g_product = 0 THEN 1 WHEN g_marketplace = 0 THEN 2 ELSE 3 END,
  p.name, m.name;
