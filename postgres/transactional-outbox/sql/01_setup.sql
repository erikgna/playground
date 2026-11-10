-- =====================================================================
-- 01_setup.sql - Tabelas e funcoes da outbox
-- =====================================================================
-- Os scripts .js rodam este arquivo sozinhos no comeco.
-- =====================================================================

DROP TABLE IF EXISTS pedidos, outbox, inbox, efeitos CASCADE;
DROP FUNCTION IF EXISTS criar_pedido(int, numeric);
DROP FUNCTION IF EXISTS pagar_pedido(int);
DROP FUNCTION IF EXISTS processar(text, text, int);
DROP FUNCTION IF EXISTS outbox_notificar();

-- Os pedidos. Valor precisa ser positivo.
CREATE TABLE pedidos (
    id     int PRIMARY KEY,
    valor  numeric(10,2) NOT NULL CHECK (valor > 0),
    status text NOT NULL DEFAULT 'criado' CHECK (status IN ('criado', 'pago'))
);

-- A outbox: avisos esperando para ir para a fila.
--   agregado_id  -> de qual pedido e o aviso
--   tipo         -> ex.: 'pedido.criado'
--   publicado_em -> vazio = ainda nao foi para a fila
CREATE TABLE outbox (
    id           bigserial PRIMARY KEY,
    agregado_id  int         NOT NULL,
    tipo         text        NOT NULL,
    payload      jsonb       NOT NULL,
    criado_em    timestamptz NOT NULL DEFAULT clock_timestamp(),
    publicado_em timestamptz
);

-- Indice so dos pendentes. Fica pequeno, mesmo com muito historico.
CREATE INDEX outbox_pendentes ON outbox (id) WHERE publicado_em IS NULL;

-- Do lado de quem RECEBE: mensagens ja tratadas.
CREATE TABLE inbox (
    mensagem_id   text PRIMARY KEY,
    processada_em timestamptz NOT NULL DEFAULT now()
);

-- O "efeito" de cada mensagem (ex.: email enviado).
-- Serve para contar quantas vezes algo aconteceu.
CREATE TABLE efeitos (
    id          bigserial PRIMARY KEY,
    mensagem_id text NOT NULL,
    tipo        text NOT NULL,
    pedido      int  NOT NULL
);

-- Cria o pedido E o aviso juntos. Funcao = tudo ou nada.
CREATE FUNCTION criar_pedido(p_id int, p_valor numeric)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
    v_evento bigint;
BEGIN
    INSERT INTO pedidos (id, valor) VALUES (p_id, p_valor);
    INSERT INTO outbox (agregado_id, tipo, payload)
    VALUES (p_id, 'pedido.criado', jsonb_build_object('pedido', p_id, 'valor', p_valor))
    RETURNING id INTO v_evento;
    RETURN v_evento;
END $$;

-- Marca como pago E grava o aviso juntos.
CREATE FUNCTION pagar_pedido(p_id int)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
    v_evento bigint;
BEGIN
    UPDATE pedidos SET status = 'pago' WHERE id = p_id AND status = 'criado';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'pedido % nao esta em criado', p_id;
    END IF;
    INSERT INTO outbox (agregado_id, tipo, payload)
    VALUES (p_id, 'pedido.pago', jsonb_build_object('pedido', p_id))
    RETURNING id INTO v_evento;
    RETURN v_evento;
END $$;

-- Quem recebe chama isto. Mensagem repetida e ignorada.
CREATE FUNCTION processar(p_mensagem_id text, p_tipo text, p_pedido int)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO inbox (mensagem_id) VALUES (p_mensagem_id)
    ON CONFLICT (mensagem_id) DO NOTHING;
    IF NOT FOUND THEN
        RETURN 'duplicada';
    END IF;
    INSERT INTO efeitos (mensagem_id, tipo, pedido) VALUES (p_mensagem_id, p_tipo, p_pedido);
    RETURN 'processada';
END $$;

-- Avisa o relay ("tem coisa nova na outbox").
-- O aviso so sai depois do COMMIT.
CREATE FUNCTION outbox_notificar()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('outbox', '');
    RETURN NULL;
END $$;

CREATE TRIGGER outbox_notificar
AFTER INSERT ON outbox
FOR EACH STATEMENT EXECUTE FUNCTION outbox_notificar();
