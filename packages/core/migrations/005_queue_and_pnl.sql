-- Очередь пересчёта: одна строка на пару (товар, склад).
-- version растёт при каждой новой пометке; обработчик удаляет строку, только если
-- за время работы version не изменилась. locked_until — аренда обработчика.

CREATE TABLE recalc_queue (
  product_id       bigint NOT NULL,
  warehouse_id     bigint NOT NULL,
  fifo_dirty_from  timestamptz,
  pnl_dirty_from   timestamptz,
  version          bigint NOT NULL DEFAULT 1,
  enqueued_at      timestamptz NOT NULL DEFAULT now(),
  locked_until     timestamptz,
  PRIMARY KEY (product_id, warehouse_id),
  CHECK (fifo_dirty_from IS NOT NULL OR pnl_dirty_from IS NOT NULL)
);
CREATE INDEX recalc_queue_enqueued_idx ON recalc_queue (enqueued_at);

-- Дневной агрегат P&L. Бизнес-день — по Europe/Moscow.

CREATE TABLE daily_pnl (
  day             date NOT NULL,
  product_id      bigint NOT NULL,
  marketplace_id  smallint NOT NULL,
  warehouse_id    bigint NOT NULL,
  qty             integer NOT NULL DEFAULT 0,
  revenue         bigint NOT NULL DEFAULT 0,
  cogs            bigint NOT NULL DEFAULT 0,
  commission      bigint NOT NULL DEFAULT 0,
  logistics       bigint NOT NULL DEFAULT 0,
  ads             bigint NOT NULL DEFAULT 0,
  uncovered_qty   integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, product_id, marketplace_id, warehouse_id)
) PARTITION BY RANGE (day);

CREATE TABLE daily_pnl_default PARTITION OF daily_pnl DEFAULT;

DO $$
DECLARE
  m date := date '2024-01-01';
BEGIN
  WHILE m < date '2031-01-01' LOOP
    EXECUTE format(
      'CREATE TABLE daily_pnl_%s PARTITION OF daily_pnl FOR VALUES FROM (%L) TO (%L)',
      to_char(m, 'YYYY_MM'), m, (m + interval '1 month')::date);
    m := (m + interval '1 month')::date;
  END LOOP;
END $$;

CREATE INDEX daily_pnl_pair_idx ON daily_pnl (product_id, warehouse_id, day);

CREATE OR REPLACE FUNCTION business_day(ts timestamptz) RETURNS date
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT (ts AT TIME ZONE 'Europe/Moscow')::date $$;
