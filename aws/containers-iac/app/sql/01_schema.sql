CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  recipient text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);

CREATE TABLE IF NOT EXISTS outbox (
  id bigserial PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES notifications (id),
  published_at timestamptz
);

CREATE INDEX IF NOT EXISTS outbox_pendentes ON outbox (id) WHERE published_at IS NULL;
