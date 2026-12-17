-- Первичные операции. Деньги — копейки (bigint), количество — целые.
-- Все операции берут id из общей последовательности: id участвует в ключе порядка
-- (occurred_at, kind_rank, id) и должен быть уникален между таблицами.

CREATE SEQUENCE operation_id_seq;

CREATE TABLE purchases (
  id            bigint PRIMARY KEY DEFAULT nextval('operation_id_seq'),
  product_id    bigint NOT NULL REFERENCES products (id),
  warehouse_id  bigint NOT NULL REFERENCES warehouses (id),
  qty           integer NOT NULL CHECK (qty > 0),
  unit_cost     bigint NOT NULL CHECK (unit_cost >= 0),
  occurred_at   timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX purchases_pair_idx ON purchases (product_id, warehouse_id, occurred_at);

CREATE TABLE sales (
  id              bigint PRIMARY KEY DEFAULT nextval('operation_id_seq'),
  marketplace_id  smallint NOT NULL REFERENCES marketplaces (id),
  product_id      bigint NOT NULL REFERENCES products (id),
  warehouse_id    bigint NOT NULL REFERENCES warehouses (id),
  qty             integer NOT NULL CHECK (qty > 0),
  unit_price      bigint NOT NULL CHECK (unit_price >= 0),
  occurred_at     timestamptz NOT NULL,
  uncovered       boolean NOT NULL DEFAULT false,  -- часть количества не покрыта остатком
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sales_pair_idx ON sales (product_id, warehouse_id, occurred_at);
CREATE INDEX sales_report_idx ON sales (product_id, marketplace_id, occurred_at);

CREATE TABLE returns (
  id            bigint PRIMARY KEY DEFAULT nextval('operation_id_seq'),
  sale_id       bigint NOT NULL REFERENCES sales (id),
  -- денормализовано из продажи: возврат приходит на склад и в пару продажи
  product_id    bigint NOT NULL REFERENCES products (id),
  warehouse_id  bigint NOT NULL REFERENCES warehouses (id),
  qty           integer NOT NULL CHECK (qty > 0),
  occurred_at   timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX returns_sale_idx ON returns (sale_id);
CREATE INDEX returns_pair_idx ON returns (product_id, warehouse_id, occurred_at);

CREATE TABLE transfers (
  id                 bigint PRIMARY KEY DEFAULT nextval('operation_id_seq'),
  product_id         bigint NOT NULL REFERENCES products (id),
  from_warehouse_id  bigint NOT NULL REFERENCES warehouses (id),
  to_warehouse_id    bigint NOT NULL REFERENCES warehouses (id),
  qty                integer NOT NULL CHECK (qty > 0),
  occurred_at        timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (from_warehouse_id <> to_warehouse_id)
);
CREATE INDEX transfers_from_idx ON transfers (product_id, from_warehouse_id, occurred_at);
CREATE INDEX transfers_to_idx ON transfers (product_id, to_warehouse_id, occurred_at);

CREATE TABLE expenses (
  id              bigint PRIMARY KEY DEFAULT nextval('operation_id_seq'),
  marketplace_id  smallint NOT NULL REFERENCES marketplaces (id),
  product_id      bigint NOT NULL REFERENCES products (id),
  warehouse_id    bigint NOT NULL REFERENCES warehouses (id),
  sale_id         bigint REFERENCES sales (id),
  type            text NOT NULL CHECK (type IN ('commission', 'logistics', 'ads')),
  amount          bigint NOT NULL,
  occurred_at     timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX expenses_pair_idx ON expenses (product_id, warehouse_id, occurred_at);
CREATE INDEX expenses_sale_idx ON expenses (sale_id);
