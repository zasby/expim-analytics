-- Слои стоимости и распределения FIFO.
--
-- stock_layers: слой создаётся поступлением (purchase_id) или перемещением (transfer_id).
-- Слой перемещения наследует цену и fifo-ключ исходного поступления (origin_purchase_id).
-- created_* — ключ порядка события, которое сделало слой доступным на складе.

CREATE TABLE stock_layers (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id          bigint NOT NULL REFERENCES products (id),
  warehouse_id        bigint NOT NULL REFERENCES warehouses (id),
  origin_purchase_id  bigint NOT NULL REFERENCES purchases (id),
  purchase_id         bigint REFERENCES purchases (id),
  transfer_id         bigint REFERENCES transfers (id),
  unit_cost           bigint NOT NULL,
  fifo_ts             timestamptz NOT NULL,   -- момент исходного поступления
  fifo_id             bigint NOT NULL,        -- id исходного поступления (тай-брейк)
  created_ts          timestamptz NOT NULL,
  created_event_id    bigint NOT NULL,
  qty_in              integer NOT NULL CHECK (qty_in >= 0),
  qty_remaining       integer NOT NULL DEFAULT 0,
  CHECK ((purchase_id IS NULL) <> (transfer_id IS NULL))
);
CREATE UNIQUE INDEX stock_layers_purchase_uq ON stock_layers (purchase_id) WHERE purchase_id IS NOT NULL;
CREATE UNIQUE INDEX stock_layers_transfer_uq ON stock_layers (transfer_id, origin_purchase_id) WHERE transfer_id IS NOT NULL;
CREATE INDEX stock_layers_pair_idx ON stock_layers (product_id, warehouse_id, created_ts);
CREATE INDEX stock_layers_origin_idx ON stock_layers (origin_purchase_id);

-- fifo_allocations: кто (продажа / перемещение / возврат) сколько взял из какого слоя.
-- Возврат пишется отрицательным количеством. layer_id IS NULL — непокрытое количество.
-- HASH-партиции по product_id: пересчёт всегда работает в пределах одного товара.

CREATE TABLE fifo_allocations (
  id                  bigint GENERATED ALWAYS AS IDENTITY,
  product_id          bigint NOT NULL,
  warehouse_id        bigint NOT NULL,
  consumer_type       text NOT NULL CHECK (consumer_type IN ('sale', 'transfer', 'return')),
  consumer_id         bigint NOT NULL,
  order_ts            timestamptz NOT NULL,
  order_rank          smallint NOT NULL,
  order_id            bigint NOT NULL,
  layer_id            bigint,
  origin_purchase_id  bigint,
  qty                 integer NOT NULL,
  unit_cost           bigint NOT NULL,
  PRIMARY KEY (product_id, id)
) PARTITION BY HASH (product_id);

DO $$
BEGIN
  FOR i IN 0..7 LOOP
    EXECUTE format(
      'CREATE TABLE fifo_allocations_p%s PARTITION OF fifo_allocations FOR VALUES WITH (MODULUS 8, REMAINDER %s)',
      i, i);
  END LOOP;
END $$;

CREATE INDEX fifo_allocations_pair_order_idx ON fifo_allocations (product_id, warehouse_id, order_ts);
CREATE INDEX fifo_allocations_consumer_idx ON fifo_allocations (product_id, consumer_type, consumer_id);
CREATE INDEX fifo_allocations_layer_idx ON fifo_allocations (product_id, layer_id);
CREATE INDEX fifo_allocations_origin_idx ON fifo_allocations (product_id, origin_purchase_id);
