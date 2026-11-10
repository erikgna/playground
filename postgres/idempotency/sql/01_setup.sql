-- =====================================================================
-- 01_setup.sql - A loja do laboratorio
-- =====================================================================
-- Uma API de pagamentos: "cobre R$ 100 da conta 1".
--
-- 3 versoes da cobranca, da pior para a melhor:
--   cobrar_sem_chave()         -> sem protecao nenhuma
--   cobrar_verificando_antes() -> "olha antes, depois insere" (quebra em paralelo)
--   cobrar()                   -> chave unica no banco (o jeito certo)
--
-- Rode com:
--   docker exec pg-idempotency psql -U postgres -d loja -f /sql/01_setup.sql
-- =====================================================================

DROP FUNCTION IF EXISTS cobrar_sem_chave(int, numeric);
DROP FUNCTION IF EXISTS cobrar_verificando_antes(text, int, numeric);
DROP FUNCTION IF EXISTS cobrar(text, int, numeric);
DROP TABLE IF EXISTS chaves_idempotencia;
DROP TABLE IF EXISTS pagamentos;
DROP TABLE IF EXISTS contas;

-- Quem paga.
CREATE TABLE contas (
    id      int PRIMARY KEY,
    titular text          NOT NULL,
    saldo   numeric(10,2) NOT NULL
);

INSERT INTO contas VALUES
    (1, 'Ana',   1000.00),
    (2, 'Bruno', 1000.00);

-- Cada linha = uma cobranca.
-- "chave" aqui NAO e unica, de proposito (para o bug da versao 2 aparecer).
CREATE TABLE pagamentos (
    id        bigserial PRIMARY KEY,
    conta_id  int           NOT NULL REFERENCES contas(id),
    valor     numeric(10,2) NOT NULL,
    chave     text,
    criado_em timestamptz   NOT NULL DEFAULT now()
);

-- A "memoria" da API. Para cada chave guarda:
--   chave           -> o codigo do cliente. UNICO: o banco nao deixa repetir.
--   hash_requisicao -> "impressao digital" dos dados (conta + valor).
--   resposta        -> o que respondemos na 1a vez.
--   criado_em       -> para apagar chaves velhas depois.
CREATE TABLE chaves_idempotencia (
    chave           text        PRIMARY KEY,
    hash_requisicao text        NOT NULL,
    resposta        jsonb,
    criado_em       timestamptz NOT NULL DEFAULT now()
);


-- =====================================================================
-- VERSAO 1: cobrar_sem_chave (o problema)
-- =====================================================================
-- Mandou 2 vezes? Cobra 2 vezes.
CREATE FUNCTION cobrar_sem_chave(p_conta int, p_valor numeric)
RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
    v_id bigint;
BEGIN
    UPDATE contas SET saldo = saldo - p_valor WHERE id = p_conta;

    INSERT INTO pagamentos (conta_id, valor)
    VALUES (p_conta, p_valor)
    RETURNING id INTO v_id;

    RETURN v_id;
END $$;


-- =====================================================================
-- VERSAO 2: cobrar_verificando_antes (a armadilha)
-- =====================================================================
--   1. "Ja existe pagamento com essa chave?" Se sim, devolve.
--   2. Se nao, cobra.
--
-- Um pedido por vez: funciona.
-- Dois juntos: os dois olham, os dois veem "nao existe", os dois cobram.
--
-- pg_sleep(0.2) simula o tempo da aplicacao. So deixa o bug mais visivel.
CREATE FUNCTION cobrar_verificando_antes(p_chave text, p_conta int, p_valor numeric)
RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
    v_id bigint;
BEGIN
    SELECT id INTO v_id FROM pagamentos WHERE chave = p_chave;
    IF FOUND THEN
        RETURN v_id;
    END IF;

    PERFORM pg_sleep(0.2);

    UPDATE contas SET saldo = saldo - p_valor WHERE id = p_conta;

    INSERT INTO pagamentos (conta_id, valor, chave)
    VALUES (p_conta, p_valor, p_chave)
    RETURNING id INTO v_id;

    RETURN v_id;
END $$;


-- =====================================================================
-- VERSAO 3: cobrar (o jeito certo)
-- =====================================================================
-- Em vez de PERGUNTAR "existe?", TENTA INSERIR a chave.
-- Como a chave e unica, o banco so deixa um passar.
--
-- ON CONFLICT DO NOTHING = "se ja existe, nao faz nada e nao da erro".
--
-- FOUND = true  -> sou o primeiro. Cobro.
-- FOUND = false -> ja usaram essa chave. Devolvo a resposta guardada.
--
-- Dois ao mesmo tempo?
--   O 1o insere a chave.
--   O 2o tenta inserir a mesma e ESPERA o 1o terminar.
--   Se o 1o confirmar, o 2o devolve a resposta dele.
--   Se o 1o desistir, o 2o vira o primeiro.
--
-- Tudo roda numa transacao so: grava tudo ou nada.
CREATE FUNCTION cobrar(p_chave text, p_conta int, p_valor numeric)
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    v_hash         text := md5(p_conta || '|' || p_valor);
    v_salva        chaves_idempotencia%ROWTYPE;
    v_pagamento_id bigint;
    v_resposta     jsonb;
BEGIN
    INSERT INTO chaves_idempotencia (chave, hash_requisicao)
    VALUES (p_chave, v_hash)
    ON CONFLICT (chave) DO NOTHING;

    IF NOT FOUND THEN
        SELECT * INTO v_salva FROM chaves_idempotencia WHERE chave = p_chave;

        -- Mesma chave, dados diferentes: erro 422.
        IF v_salva.hash_requisicao <> v_hash THEN
            RETURN jsonb_build_object(
                'status', 422,
                'erro',   'chave ja usada com outros dados'
            );
        END IF;

        -- Mesma chave, mesmos dados: devolve a resposta guardada.
        -- "repetida" e so para voce ver no terminal.
        RETURN v_salva.resposta || '{"repetida": true}';
    END IF;

    -- Daqui para baixo, so o primeiro chega.
    PERFORM pg_sleep(0.2);

    UPDATE contas SET saldo = saldo - p_valor
    WHERE id = p_conta AND saldo >= p_valor;

    IF NOT FOUND THEN
        v_resposta := jsonb_build_object('status', 402, 'erro', 'saldo insuficiente');
    ELSE
        INSERT INTO pagamentos (conta_id, valor, chave)
        VALUES (p_conta, p_valor, p_chave)
        RETURNING id INTO v_pagamento_id;

        v_resposta := jsonb_build_object('status', 201, 'pagamento_id', v_pagamento_id);
    END IF;

    -- Guarda a resposta junto da chave.
    UPDATE chaves_idempotencia SET resposta = v_resposta WHERE chave = p_chave;

    RETURN v_resposta;
END $$;


SELECT * FROM contas ORDER BY id;
