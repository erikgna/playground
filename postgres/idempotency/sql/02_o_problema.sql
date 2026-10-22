-- =====================================================================
-- 02_o_problema.sql  -  Por que precisamos de idempotencia?
-- =====================================================================
--
-- A historia que acontece todo dia em producao:
--
--   1. O app do cliente manda "cobre R$ 100".
--   2. O servidor cobra e grava no banco. Tudo certo.
--   3. A resposta se perde no caminho (wifi caiu, timeout, proxy).
--   4. O app nao sabe se deu certo. O que ele faz? TENTA DE NOVO.
--   5. O servidor recebe um pedido "novo" e cobra de novo.
--
--   Resultado: o cliente pagou R$ 200 por uma compra de R$ 100.
--
-- O problema nao e o retry. Retry e bom e necessario.
-- O problema e que a operacao "cobrar" NAO E IDEMPOTENTE.
--
-- IDEMPOTENTE = executar 1 vez ou 10 vezes da o MESMO resultado final.
--   - "definir saldo = 500"        -> idempotente
--   - "apagar o pedido 42"         -> idempotente
--   - "somar 100 ao saldo"         -> NAO idempotente
--   - "criar um pagamento"         -> NAO idempotente
--
-- Rode linha a linha num terminal:
--   docker exec -it pg-idempotency psql -U postgres -d loja
-- =====================================================================


-- passo 1: o cliente pede a cobranca
SELECT cobrar_sem_chave(1, 100);

-- passo 2: a resposta "se perdeu". O app tenta de novo, com os MESMOS dados.
SELECT cobrar_sem_chave(1, 100);

-- passo 3: o estrago
SELECT * FROM contas WHERE id = 1;
-- saldo = 800. A Ana foi cobrada 2 vezes.

SELECT id, conta_id, valor, chave FROM pagamentos;
-- 2 pagamentos. O banco nao tem como saber que eram o "mesmo" pedido,
-- porque nada nos dados diz isso.

-- passo 4: a ideia da solucao
-- O CLIENTE gera um identificador unico para a INTENCAO de pagar
-- (normalmente um UUID), e manda esse mesmo identificador em todas
-- as tentativas. Na HTTP isso vai no header:
--
--     POST /pagamentos
--     Idempotency-Key: 7f3c9e2a-...
--
-- O servidor usa essa chave para reconhecer: "esse pedido eu ja vi".
-- Repare: quem gera a chave e o CLIENTE, antes da primeira tentativa.
-- Se o servidor gerasse, cada retry teria uma chave nova e nada mudaria.

SELECT gen_random_uuid() AS chave_que_o_app_geraria;
