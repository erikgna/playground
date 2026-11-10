-- =====================================================================
-- 01_setup.sql - A loja do laboratorio
-- =====================================================================
-- Um checkout tem varios passos:
--   1. cobrar o cliente
--   2. baixar o estoque
--   3. marcar o pedido como pago
--   4. avisar outros sistemas (email, pontos) por uma fila
--
-- Qualquer passo pode falhar, ou ser repetido.
--
-- Rode de novo sempre que quiser voltar ao inicio:
--   docker exec pg-retries psql -U postgres -d loja -f /sql/01_setup.sql
-- =====================================================================

DROP FUNCTION IF EXISTS cobrar_sem_chave(int, numeric);
DROP FUNCTION IF EXISTS cobrar(text, int, numeric);
DROP FUNCTION IF EXISTS gateway_cobrar(text, numeric);
DROP FUNCTION IF EXISTS gateway_estornar(text);
DROP FUNCTION IF EXISTS processar_sem_dedup(text, int);
DROP FUNCTION IF EXISTS processar(text, int);
DROP TABLE IF EXISTS pagamentos, chaves_idempotencia, pedidos, estoque,
                     contas, mensagens_processadas, emails, pontos,
                     gateway_cobrancas;

-- Quem paga. O CHECK impede saldo negativo.
CREATE TABLE contas (
    id      int PRIMARY KEY,
    titular text          NOT NULL,
    saldo   numeric(10,2) NOT NULL CHECK (saldo >= 0)
);

-- O que existe para vender.
-- A camiseta comeca com ZERO, de proposito: vai causar uma falha no meio.
CREATE TABLE estoque (
    produto    text PRIMARY KEY,
    quantidade int  NOT NULL CHECK (quantidade >= 0)
);

-- Pedidos. O status segue este caminho:
--
--     criado --> pagando --> pago
--                   |
--                   +------> cancelado  (deu errado depois de cobrar)
--
-- "pagando" = "comecei a cobrar e ainda nao sei como terminou".
CREATE TABLE pedidos (
    id            int PRIMARY KEY,
    conta_id      int           NOT NULL REFERENCES contas(id),
    produto       text          NOT NULL REFERENCES estoque(produto),
    valor         numeric(10,2) NOT NULL,
    status        text          NOT NULL DEFAULT 'criado'
                  CHECK (status IN ('criado', 'pagando', 'pago', 'cancelado')),
    atualizado_em timestamptz   NOT NULL DEFAULT now()
);

-- A API de cobranca (versao curta da POC postgres/idempotency).
CREATE TABLE pagamentos (
    id        bigserial PRIMARY KEY,
    conta_id  int           NOT NULL REFERENCES contas(id),
    valor     numeric(10,2) NOT NULL,
    criado_em timestamptz   NOT NULL DEFAULT now()
);

CREATE TABLE chaves_idempotencia (
    chave     text PRIMARY KEY,
    resposta  jsonb,
    criado_em timestamptz NOT NULL DEFAULT now()
);

-- Quem consome a fila. Quando um pedido e pago:
--   - manda um email (tabela emails)
--   - soma 10 pontos (tabela pontos)
--
-- mensagens_processadas = lista das mensagens que ja foram tratadas.
-- O id e unico: a mesma mensagem nunca entra 2 vezes.
CREATE TABLE emails (
    id        bigserial PRIMARY KEY,
    pedido_id int  NOT NULL,
    texto     text NOT NULL
);

CREATE TABLE pontos (
    conta_id int PRIMARY KEY REFERENCES contas(id),
    total    int NOT NULL
);

CREATE TABLE mensagens_processadas (
    mensagem_id   text PRIMARY KEY,
    processada_em timestamptz NOT NULL DEFAULT now()
);

-- Finge ser um servico EXTERNO de cartao (tipo Stripe).
-- Nosso ROLLBACK NAO desfaz nada aqui.
-- Aceita chave: cobrar 2 vezes com a mesma chave = 1 cobranca so.
CREATE TABLE gateway_cobrancas (
    chave     text PRIMARY KEY,
    valor     numeric(10,2) NOT NULL,
    status    text NOT NULL DEFAULT 'cobrado',
    criado_em timestamptz NOT NULL DEFAULT now()
);

INSERT INTO contas  VALUES (1, 'Ana', 1000.00);
INSERT INTO pontos  VALUES (1, 0);
INSERT INTO estoque VALUES ('caneca', 1), ('camiseta', 0);
INSERT INTO pedidos (id, conta_id, produto, valor) VALUES
    (1, 1, 'caneca',   100.00),
    (2, 1, 'camiseta', 100.00);


-- =====================================================================
-- Cobranca SEM protecao
-- =====================================================================
-- Responde como uma API:
--   {"status": 201, ...} -> cobrou
--   {"status": 402}      -> saldo insuficiente (repetir nao adianta)
CREATE FUNCTION cobrar_sem_chave(p_conta int, p_valor numeric)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    v_saldo numeric;
    v_id    bigint;
BEGIN
    SELECT saldo INTO v_saldo FROM contas WHERE id = p_conta FOR UPDATE;
    IF v_saldo < p_valor THEN
        RETURN jsonb_build_object('status', 402, 'erro', 'saldo insuficiente');
    END IF;

    UPDATE contas SET saldo = saldo - p_valor WHERE id = p_conta;
    INSERT INTO pagamentos (conta_id, valor) VALUES (p_conta, p_valor)
    RETURNING id INTO v_id;

    RETURN jsonb_build_object('status', 201, 'pagamento_id', v_id);
END $$;


-- =====================================================================
-- Cobranca COM chave (idempotente)
-- =====================================================================
--   1. Tenta inserir a chave. So um consegue.
--   2. Ja existia? Devolve a resposta guardada. Nao cobra.
--   3. Nao existia? Cobra e guarda a resposta.
CREATE FUNCTION cobrar(p_chave text, p_conta int, p_valor numeric)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    v_resposta jsonb;
BEGIN
    INSERT INTO chaves_idempotencia (chave) VALUES (p_chave)
    ON CONFLICT (chave) DO NOTHING;

    IF NOT FOUND THEN
        SELECT resposta INTO v_resposta FROM chaves_idempotencia WHERE chave = p_chave;
        RETURN v_resposta || jsonb_build_object('repetida', true);
    END IF;

    v_resposta := cobrar_sem_chave(p_conta, p_valor);

    UPDATE chaves_idempotencia SET resposta = v_resposta WHERE chave = p_chave;
    RETURN v_resposta;
END $$;


-- =====================================================================
-- O servico externo de cartao (falso)
-- =====================================================================
-- gateway_cobrar:
--   "nova": true  -> cobrou agora
--   "nova": false -> essa chave ja tinha sido cobrada
CREATE FUNCTION gateway_cobrar(p_chave text, p_valor numeric)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    v_nova boolean;
BEGIN
    INSERT INTO gateway_cobrancas (chave, valor) VALUES (p_chave, p_valor)
    ON CONFLICT (chave) DO NOTHING;
    v_nova := FOUND;

    RETURN (SELECT jsonb_build_object('chave', chave, 'valor', valor,
                                      'status', status, 'nova', v_nova)
            FROM gateway_cobrancas WHERE chave = p_chave);
END $$;

-- gateway_estornar: devolve o dinheiro.
-- Estornar 2 vezes nao devolve o dobro.
CREATE FUNCTION gateway_estornar(p_chave text)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
    UPDATE gateway_cobrancas SET status = 'estornado' WHERE chave = p_chave;
    RETURN (SELECT jsonb_build_object('chave', chave, 'status', status)
            FROM gateway_cobrancas WHERE chave = p_chave);
END $$;


-- =====================================================================
-- Consumidor da fila SEM protecao
-- =====================================================================
-- Mesma mensagem 2 vezes = 2 emails e 20 pontos.
CREATE FUNCTION processar_sem_dedup(p_mensagem_id text, p_pedido int)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO emails (pedido_id, texto)
    VALUES (p_pedido, 'Seu pedido ' || p_pedido || ' foi pago!');
    UPDATE pontos SET total = total + 10 WHERE conta_id = 1;
    RETURN 'processada';
END $$;


-- =====================================================================
-- Consumidor da fila COM inbox
-- =====================================================================
--   1. Tenta registrar o id da mensagem.
--   2. Ja estava la? Duplicata. Nao faz nada.
--   3. Nao estava? Faz o trabalho.
--
-- Registro e trabalho na MESMA transacao: tudo ou nada.
CREATE FUNCTION processar(p_mensagem_id text, p_pedido int)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO mensagens_processadas (mensagem_id) VALUES (p_mensagem_id)
    ON CONFLICT (mensagem_id) DO NOTHING;

    IF NOT FOUND THEN
        RETURN 'duplicada, ignorada';
    END IF;

    RETURN processar_sem_dedup(p_mensagem_id, p_pedido);
END $$;
