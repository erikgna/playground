-- =====================================================================
-- 01_setup.sql  -  A "loja" do laboratorio de retries e falhas
-- =====================================================================
--
-- Cenario: uma loja online. Um checkout tem VARIOS passos:
--
--   1. cobrar o cliente
--   2. baixar o estoque
--   3. marcar o pedido como pago
--   4. avisar outros sistemas (email, pontos de fidelidade) por uma fila
--
-- Cada passo pode falhar. E pode falhar NO MEIO. E pode ser repetido.
-- Este arquivo cria tudo que as licoes precisam. Rode de novo sempre
-- que quiser voltar ao estado inicial:
--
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

-- ---------------------------------------------------------------------
-- contas: quem paga
-- ---------------------------------------------------------------------
-- O CHECK (saldo >= 0) e uma regra que o BANCO garante. Se algum
-- comando tentar deixar o saldo negativo, o banco recusa com erro.
CREATE TABLE contas (
    id      int PRIMARY KEY,
    titular text          NOT NULL,
    saldo   numeric(10,2) NOT NULL CHECK (saldo >= 0)
);

-- ---------------------------------------------------------------------
-- estoque: o que existe para vender
-- ---------------------------------------------------------------------
-- A camiseta comeca com ZERO unidades de proposito: e assim que vamos
-- provocar uma falha "no meio" do checkout (o CHECK vai recusar -1).
CREATE TABLE estoque (
    produto    text PRIMARY KEY,
    quantidade int  NOT NULL CHECK (quantidade >= 0)
);

-- ---------------------------------------------------------------------
-- pedidos: o pedido tem um STATUS, ou seja, uma maquina de estados
-- ---------------------------------------------------------------------
-- Os estados possiveis e os caminhos permitidos:
--
--     criado --> pagando --> pago
--                   |
--                   +------> cancelado   (pagou mas deu errado depois: estorno)
--
-- "pagando" e o estado mais importante da licao 04: significa
-- "comecei a falar com o gateway e ainda nao sei como terminou".
-- atualizado_em diz ha quanto tempo o pedido esta parado no estado.
CREATE TABLE pedidos (
    id            int PRIMARY KEY,
    conta_id      int           NOT NULL REFERENCES contas(id),
    produto       text          NOT NULL REFERENCES estoque(produto),
    valor         numeric(10,2) NOT NULL,
    status        text          NOT NULL DEFAULT 'criado'
                  CHECK (status IN ('criado', 'pagando', 'pago', 'cancelado')),
    atualizado_em timestamptz   NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- pagamentos + chaves_idempotencia: a API de cobranca
-- ---------------------------------------------------------------------
-- Igual a POC postgres/idempotency, em versao enxuta.
-- chaves_idempotencia guarda, para cada chave, a resposta da 1a vez.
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

-- ---------------------------------------------------------------------
-- O "consumidor da fila": efeitos de uma mensagem "pedido pago"
-- ---------------------------------------------------------------------
-- Quando um pedido e pago, uma mensagem chega numa fila e o consumidor:
--   - manda um email     (tabela emails)
--   - soma 10 pontos     (tabela pontos)
--
-- mensagens_processadas e a "caixa de entrada" (inbox): a lista de
-- mensagens que JA tiveram efeito. mensagem_id e PRIMARY KEY, entao a
-- mesma mensagem nunca aparece duas vezes ali.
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

-- ---------------------------------------------------------------------
-- gateway_cobrancas: finge ser um sistema EXTERNO (Stripe, Adyen...)
-- ---------------------------------------------------------------------
-- Na vida real isso estaria em OUTRO servidor, de OUTRA empresa.
-- O ponto principal: o nosso ROLLBACK NAO desfaz nada aqui.
-- Por isso, nas licoes, as chamadas ao gateway sao sempre feitas
-- FORA de qualquer BEGIN/COMMIT nosso.
--
-- Como todo gateway serio, ele aceita uma chave de idempotencia:
-- cobrar duas vezes com a mesma chave devolve a MESMA cobranca.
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
-- API de cobranca, versao SEM protecao
-- =====================================================================
-- Devolve uma "resposta HTTP" em JSON:
--   {"status": 201, "pagamento_id": N}   -> cobrou
--   {"status": 402}                      -> saldo insuficiente
--
-- 402 e um erro PERMANENTE: repetir a mesma chamada vai dar 402 de
-- novo. Ja um timeout e TRANSITORIO: talvez na proxima de certo.
-- Essa diferenca e o que decide se vale fazer retry (veja retry.sh).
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
-- API de cobranca, versao IDEMPOTENTE (com chave)
-- =====================================================================
-- Passo a passo:
--   1. Tenta INSERIR a chave. A chave e PRIMARY KEY, entao so UMA
--      requisicao consegue, mesmo com varias ao mesmo tempo.
--   2. Nao conseguiu? Alguem ja usou essa chave. Devolve a resposta
--      guardada, marcando "repetida": true. NAO cobra de novo.
--   3. Conseguiu? Faz a cobranca e guarda a resposta junto da chave.
--
-- Tudo isso roda numa transacao so (uma funcao e sempre atomica):
-- se der erro no meio, a chave some junto com a cobranca, e o proximo
-- retry tenta de verdade. Detalhes na POC postgres/idempotency.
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
-- O gateway externo (simulado)
-- =====================================================================
-- gateway_cobrar: cobra o cartao. Idempotente pela chave.
--   "nova": true  -> cobrou agora
--   "nova": false -> essa chave ja tinha sido cobrada, nada mudou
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

-- gateway_estornar: devolve o dinheiro. Tambem idempotente: estornar
-- duas vezes nao devolve o dobro, so muda o status para 'estornado'.
CREATE FUNCTION gateway_estornar(p_chave text)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
    UPDATE gateway_cobrancas SET status = 'estornado' WHERE chave = p_chave;
    RETURN (SELECT jsonb_build_object('chave', chave, 'status', status)
            FROM gateway_cobrancas WHERE chave = p_chave);
END $$;


-- =====================================================================
-- Consumidor da fila, versao SEM deduplicacao
-- =====================================================================
-- Recebe a mensagem "pedido X foi pago" e aplica os efeitos.
-- Se a fila entregar a mesma mensagem 2 vezes: 2 emails, 20 pontos.
CREATE FUNCTION processar_sem_dedup(p_mensagem_id text, p_pedido int)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO emails (pedido_id, texto)
    VALUES (p_pedido, 'Seu pedido ' || p_pedido || ' foi pago!');
    UPDATE pontos SET total = total + 10 WHERE conta_id = 1;
    RETURN 'processada';
END $$;


-- =====================================================================
-- Consumidor da fila, versao COM inbox (deduplicacao)
-- =====================================================================
-- Mesmo truque da chave de idempotencia, so que do lado de quem
-- CONSOME a mensagem:
--   1. Tenta registrar o id da mensagem em mensagens_processadas.
--   2. Ja estava la? E duplicata. Nao faz nada, so confirma (ack).
--   3. Nao estava? Aplica os efeitos.
--
-- O registro e os efeitos ficam na MESMA transacao. Isso e o que
-- impede os dois erros classicos:
--   - marcar como processada e cair antes do efeito  -> mensagem perdida
--   - fazer o efeito e cair antes de marcar           -> efeito duplicado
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
