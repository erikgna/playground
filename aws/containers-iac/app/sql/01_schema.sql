-- Notificações. idempotency_key é UNIQUE: o mesmo pedido não entra duas vezes.
CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  recipient text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);

-- Caixa de saída: o que ainda precisa ir para a fila (published_at vazio = pendente).
CREATE TABLE IF NOT EXISTS outbox (
  id bigserial PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES notifications (id),
  published_at timestamptz
);

-- Índice para achar rápido só os pendentes.
CREATE INDEX IF NOT EXISTS outbox_pendentes ON outbox (id) WHERE published_at IS NULL;
