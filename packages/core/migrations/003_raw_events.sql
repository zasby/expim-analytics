-- Сырой слой: события площадок как пришли. Идемпотентность по (source, external_id),
-- изменение содержимого определяется по payload_hash.

CREATE TABLE raw_events (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source            text NOT NULL,                -- ozon | wb | fixture
  external_id       text NOT NULL,
  kind              text NOT NULL,                -- sale | expense
  payload           jsonb NOT NULL,
  payload_hash      text NOT NULL,
  status            text NOT NULL CHECK (status IN ('applied', 'unmapped')),
  normalized_table  text,
  normalized_id     bigint,
  received_at       timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, external_id)
);
CREATE INDEX raw_events_unmapped_idx ON raw_events (status) WHERE status = 'unmapped';
