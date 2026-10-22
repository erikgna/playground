-- =====================================================================
-- 01_setup.sql  -  Criando a "loja" que vamos usar no laboratorio
-- =====================================================================
--
-- Cenario: uma API de pagamentos. O cliente manda "cobre R$ 100 da
-- conta 1". A API debita o saldo e grava um registro de pagamento.
--
-- Vamos criar TRES versoes da mesma operacao "cobrar", da pior para a
-- melhor, para voce ver a diferenca na pratica:
--
--   cobrar_sem_chave()        -> nenhuma protecao contra repeticao
--   cobrar_verificando_antes()-> "olha se ja existe, se nao, insere"
--                                (parece certo, mas quebra em paralelo)
--   cobrar()                  -> chave unica no banco (o jeito certo)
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

-- ---------------------------------------------------------------------
-- Tabela 1: contas (quem vai pagar)
-- ---------------------------------------------------------------------
CREATE TABLE contas (
    id      int PRIMARY KEY,
    titular text          NOT NULL,
    saldo   numeric(10,2) NOT NULL
);

INSERT INTO contas VALUES
    (1, 'Ana',   1000.00),
    (2, 'Bruno', 1000.00);

-- ---------------------------------------------------------------------
-- Tabela 2: pagamentos (cada linha = uma cobranca feita)
-- ---------------------------------------------------------------------
-- A coluna "chave" guarda a chave de idempotencia enviada pelo cliente.
-- Repare: aqui ela NAO tem UNIQUE. De proposito. E isso que permite
-- o bug da funcao cobrar_verificando_antes() aparecer.
CREATE TABLE pagamentos (
    id        bigserial PRIMARY KEY,
    conta_id  int           NOT NULL REFERENCES contas(id),
    valor     numeric(10,2) NOT NULL,
    chave     text,
    criado_em timestamptz   NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Tabela 3: chaves_idempotencia (a "memoria" da API)
-- ---------------------------------------------------------------------
-- Esta e a peca central do padrao. Para cada chave recebida, guardamos:
--
--   chave           -> o valor que o cliente mandou. PRIMARY KEY = UNICA.
--                      O BANCO garante que duas linhas com a mesma chave
--                      nunca vao existir, nem com 1000 requisicoes juntas.
--
--   hash_requisicao -> uma "impressao digital" dos dados da requisicao
--                      (conta + valor). Serve para detectar o cliente que
--                      reusa a mesma chave com dados DIFERENTES (bug dele).
--
--   resposta        -> a resposta que demos na primeira vez. Se a mesma
--                      chave chegar de novo, devolvemos ISSO, sem cobrar.
--
--   criado_em       -> chaves nao precisam viver para sempre. Um job pode
--                      apagar as com mais de 24h (a Stripe faz assim).
CREATE TABLE chaves_idempotencia (
    chave           text        PRIMARY KEY,
    hash_requisicao text        NOT NULL,
    resposta        jsonb,
    criado_em       timestamptz NOT NULL DEFAULT now()
);


-- =====================================================================
-- VERSAO 1: cobrar_sem_chave  (o problema)
-- =====================================================================
-- Faz o que pediram e pronto. Se o cliente mandar 2 vezes, cobra 2 vezes.
-- Retorna o id do pagamento criado.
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
-- VERSAO 2: cobrar_verificando_antes  (a armadilha)
-- =====================================================================
-- A ideia que todo mundo tem primeiro:
--   1. "Ja existe pagamento com essa chave?"
--   2. Se sim, devolve ele.
--   3. Se nao, cobra e grava.
--
-- Funciona perfeitamente quando as requisicoes chegam UMA DE CADA VEZ.
-- Mas se duas chegam JUNTAS, as duas fazem o passo 1 ao mesmo tempo,
-- as duas ouvem "nao existe", e as duas cobram. Isso se chama
-- "check-then-act" (verificar e depois agir) e e uma condicao de corrida.
--
-- O pg_sleep(0.2) simula o tempo que a sua aplicacao gasta entre o
-- SELECT e o INSERT (validar dados, chamar outro servico, etc).
-- Ele so deixa a janela do bug maior para voce conseguir ver.
-- Sem ele o bug continua existindo, so acontece com menos frequencia.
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
-- VERSAO 3: cobrar  (o jeito certo)
-- =====================================================================
-- A diferenca principal: em vez de PERGUNTAR "existe?", a gente TENTA
-- INSERIR a chave numa coluna UNIQUE. Quem decide quem ganha e o banco,
-- de forma atomica (tudo ou nada, sem meio termo).
--
-- INSERT ... ON CONFLICT (chave) DO NOTHING significa:
--   "insira; se ja existir uma linha com essa chave, nao faca nada e
--    nao de erro".
--
-- Depois do INSERT, a variavel especial FOUND diz se a linha entrou:
--   FOUND = true  -> eu sou a PRIMEIRA requisicao com essa chave. Cobro.
--   FOUND = false -> alguem ja usou essa chave. Devolvo a resposta salva.
--
-- E se duas requisicoes chegarem JUNTAS?
--   A primeira insere a chave (ainda sem COMMIT).
--   A segunda tenta inserir a mesma chave e FICA ESPERANDO, porque o
--   indice unico sabe que tem alguem "segurando" aquele valor.
--   Quando a primeira faz COMMIT, a segunda acorda, ve o conflito,
--   e vai ler a resposta que a primeira gravou.
--   Se a primeira fizer ROLLBACK, a chave some e a segunda entra no lugar.
--
-- Tudo dentro de uma funcao roda numa UNICA transacao: ou a chave, o
-- debito, o pagamento e a resposta sao gravados juntos, ou nada e.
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

        -- Mesma chave, dados diferentes: o cliente esta confuso.
        -- Nao cobramos e avisamos com 422 (Unprocessable Entity).
        IF v_salva.hash_requisicao <> v_hash THEN
            RETURN jsonb_build_object(
                'status', 422,
                'erro',   'chave ja usada com outros dados'
            );
        END IF;

        -- Mesma chave, mesmos dados: e uma repeticao. Devolve a resposta
        -- original e marca "repetida" so para voce enxergar no terminal.
        RETURN v_salva.resposta || '{"repetida": true}';
    END IF;

    -- Daqui para baixo so a PRIMEIRA requisicao com essa chave chega.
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

    -- Guarda a resposta junto da chave. A proxima repeticao vai ler daqui.
    UPDATE chaves_idempotencia SET resposta = v_resposta WHERE chave = p_chave;

    RETURN v_resposta;
END $$;


SELECT * FROM contas ORDER BY id;
