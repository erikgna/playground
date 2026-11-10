-- =====================================================================
-- 02_passo_a_passo.sql - A corrida em camera lenta
-- =====================================================================
-- Aqui voce e a Ana [A] e o Bruno [B], e controla cada passo.
--
-- Resetar os dados:
--   docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql
--
-- Abra 2 terminais:
--   docker exec -it pg-race psql -U postgres -d shows
--
-- Cole UM passo por vez. Deu errado? ROLLBACK; nos dois e resete.
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: LOST UPDATE
-- ---------------------------------------------------------------------

-- [A] passo 1: Ana ve quantos restam
BEGIN;
SELECT disponiveis FROM eventos WHERE id = 1;
-- 10

-- [B] passo 2: Bruno tambem
BEGIN;
SELECT disponiveis FROM eventos WHERE id = 1;
-- 10

-- [A] passo 3: Ana calcula 10 - 1 = 9 e grava
UPDATE eventos SET disponiveis = 9 WHERE id = 1;
INSERT INTO vendas (evento_id, comprador) VALUES (1, 'ana');
COMMIT;

-- [B] passo 4: Bruno tambem calcula 9 e grava
UPDATE eventos SET disponiveis = 9 WHERE id = 1;
INSERT INTO vendas (evento_id, comprador) VALUES (1, 'bruno');
COMMIT;

-- [A] passo 5:
SELECT disponiveis FROM eventos WHERE id = 1;
SELECT count(*) FROM vendas;
-- 2 vendas, estoque 9. Um ingresso sumiu da conta.
-- O erro foi calcular fora do banco com um valor velho.


-- ---------------------------------------------------------------------
-- CENARIO 2: FOR UPDATE (trava antes de ler)
-- ---------------------------------------------------------------------
-- Resete:  docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql

-- [A] passo 6: Ana le e trava
BEGIN;
SELECT disponiveis FROM eventos WHERE id = 1 FOR UPDATE;
-- 10. Linha travada.

-- [B] passo 7: Bruno tenta o mesmo
BEGIN;
SELECT disponiveis FROM eventos WHERE id = 1 FOR UPDATE;
-- TRAVOU. Esta esperando a Ana.
-- (Um SELECT sem FOR UPDATE nao travaria.)

-- [A] passo 8: Ana grava e solta
UPDATE eventos SET disponiveis = 9 WHERE id = 1;
INSERT INTO vendas (evento_id, comprador) VALUES (1, 'ana');
COMMIT;
-- [B] destravou e mostrou 9, o valor novo.

-- [B] passo 9: Bruno calcula com o valor certo
UPDATE eventos SET disponiveis = 8 WHERE id = 1;
INSERT INTO vendas (evento_id, comprador) VALUES (1, 'bruno');
COMMIT;

-- [A] passo 10:
SELECT disponiveis FROM eventos WHERE id = 1;
SELECT count(*) FROM vendas;
-- 8 + 2 = 10. Certo.


-- ---------------------------------------------------------------------
-- CENARIO 3: regra dentro do UPDATE
-- ---------------------------------------------------------------------
-- So 1 ingresso, dois tentando. Resete e deixe 1:
--   docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql
--   docker exec pg-race psql -U postgres -d shows -c "UPDATE eventos SET disponiveis = 1"

-- [A] passo 11:
BEGIN;
UPDATE eventos SET disponiveis = disponiveis - 1 WHERE id = 1 AND disponiveis > 0;
-- UPDATE 1 -> Ana pegou o ultimo.

-- [B] passo 12:
BEGIN;
UPDATE eventos SET disponiveis = disponiveis - 1 WHERE id = 1 AND disponiveis > 0;
-- TRAVOU, esperando a Ana.

-- [A] passo 13:
COMMIT;
-- [B] destravou com "UPDATE 0".
-- O banco releu: disponiveis = 0, o WHERE nao bate, nada mudou.
-- A aplicacao do Bruno responde "esgotado".

-- [B] passo 14:
COMMIT;
SELECT disponiveis FROM eventos WHERE id = 1;
-- 0. Nunca negativo.


-- ---------------------------------------------------------------------
-- CENARIO 4: SERIALIZABLE (o banco percebe e cancela)
-- ---------------------------------------------------------------------
-- Mesmo codigo do cenario 1, so muda o nivel.
-- Resete:  docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql

-- [A] passo 15:
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT disponiveis FROM eventos WHERE id = 1;
-- 10

-- [B] passo 16:
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT disponiveis FROM eventos WHERE id = 1;
-- 10

-- [A] passo 17:
UPDATE eventos SET disponiveis = 9 WHERE id = 1;
COMMIT;

-- [B] passo 18:
UPDATE eventos SET disponiveis = 9 WHERE id = 1;
-- ERROR: could not serialize access due to concurrent update
-- O banco sabe que Bruno leu um valor que ja mudou. Cancela.

-- [B] passo 19:
ROLLBACK;
-- Na aplicacao real: tenta de novo do zero.
-- Na 2a vez, Bruno le 9, grava 8, e tudo fecha.
