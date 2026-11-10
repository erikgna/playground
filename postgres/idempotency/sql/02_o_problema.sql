-- =====================================================================
-- 02_o_problema.sql - Por que precisamos de idempotencia?
-- =====================================================================
-- Acontece todo dia:
--   1. O app manda "cobre R$ 100".
--   2. O servidor cobra.
--   3. A resposta se perde (wifi caiu).
--   4. O app tenta de novo.
--   5. O servidor cobra de novo.
--
-- Resultado: o cliente pagou R$ 200.
--
-- Tentar de novo e normal. O problema e que "cobrar" NAO e idempotente
-- (fazer 2 vezes da resultado diferente de fazer 1).
--
-- Rode num terminal:
--   docker exec -it pg-idempotency psql -U postgres -d loja
-- =====================================================================


-- passo 1: o cliente pede
SELECT cobrar_sem_chave(1, 100);

-- passo 2: a resposta se perdeu. O app repete.
SELECT cobrar_sem_chave(1, 100);

-- passo 3: o estrago
SELECT * FROM contas WHERE id = 1;
-- 800. Cobrou 2 vezes.

SELECT id, conta_id, valor, chave FROM pagamentos;
-- 2 pagamentos. O banco nao tem como saber que era o mesmo pedido.

-- passo 4: a ideia da solucao
-- O APP cria um codigo unico para o pedido e manda o mesmo
-- em todas as tentativas:
--
--     POST /pagamentos
--     Idempotency-Key: 7f3c9e2a-...
--
-- Quem cria e o APP. Se fosse o servidor, cada tentativa teria
-- um codigo novo e nada mudaria.

SELECT gen_random_uuid() AS chave_que_o_app_geraria;
