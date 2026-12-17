-- Справочники: товары, площадки, склады, идентификаторы товаров на площадках.

CREATE TABLE products (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sku         text NOT NULL UNIQUE,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE marketplaces (
  id    smallint PRIMARY KEY,
  code  text NOT NULL UNIQUE,      -- ozon | wb
  name  text NOT NULL
);

INSERT INTO marketplaces (id, code, name) VALUES (1, 'ozon', 'Ozon'), (2, 'wb', 'Wildberries');

CREATE TABLE warehouses (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code            text NOT NULL UNIQUE,
  name            text NOT NULL,
  type            text NOT NULL CHECK (type IN ('own', 'fbo')),
  marketplace_id  smallint REFERENCES marketplaces (id),
  CHECK ((type = 'fbo') = (marketplace_id IS NOT NULL))
);

CREATE TABLE marketplace_listings (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  marketplace_id  smallint NOT NULL REFERENCES marketplaces (id),
  external_id     text NOT NULL,
  product_id      bigint NOT NULL REFERENCES products (id),
  UNIQUE (marketplace_id, external_id)
);
CREATE INDEX marketplace_listings_product_idx ON marketplace_listings (product_id);
