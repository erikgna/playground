-- =====================================================================
-- 05_serializable.sql - Write skew
-- =====================================================================
-- Hospital. Regra: pelo menos 1 medico de plantao.
-- Alice e Bob estao de plantao. Os dois pedem para sair AO MESMO TEMPO.
--
-- O sistema:
--   1. conta quantos estao de plantao
--   2. se tiver 2 ou mais, deixa sair
--
-- Cada um muda uma linha DIFERENTE. Entao nao ha conflito direto.
--
-- Abra [A] (Alice) e [B] (Bob). Rode na ordem.
-- =====================================================================


-- ---------------------------------------------------------------------
-- TENTATIVA 1: REPEATABLE READ -> regra quebrada
-- ---------------------------------------------------------------------

-- [A] passo 1:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT count(*) FROM plantao WHERE de_plantao;
-- 2 -> "posso sair"

-- [B] passo 2:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT count(*) FROM plantao WHERE de_plantao;
-- 2 -> "posso sair"

-- [A] passo 3:
UPDATE plantao SET de_plantao = false WHERE medico = 'Dra. Alice';
COMMIT;

-- [B] passo 4: (nao trava, e outra linha)
UPDATE plantao SET de_plantao = false WHERE medico = 'Dr. Bob';
COMMIT;

-- passo 5:
SELECT * FROM plantao;
-- Ninguem de plantao! Regra quebrada, sem nenhum erro.

UPDATE plantao SET de_plantao = true;


-- ---------------------------------------------------------------------
-- TENTATIVA 2: SERIALIZABLE -> o Postgres percebe e bloqueia
-- ---------------------------------------------------------------------
-- Aqui o Postgres anota o que cada um LEU. Se perceber que o
-- resultado nao faz sentido, cancela um dos dois.

-- [A] passo 1:
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT count(*) FROM plantao WHERE de_plantao;

-- [B] passo 2:
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT count(*) FROM plantao WHERE de_plantao;

-- [A] passo 3:
UPDATE plantao SET de_plantao = false WHERE medico = 'Dra. Alice';
COMMIT;

-- [B] passo 4:
UPDATE plantao SET de_plantao = false WHERE medico = 'Dr. Bob';
-- ERROR: could not serialize access due to read/write dependencies
-- (o erro pode vir aqui ou no COMMIT)
ROLLBACK;

SELECT * FROM plantao;
-- Bob continua de plantao. Regra respeitada.
-- A aplicacao tenta de novo, le "1" e diz "voce nao pode sair".

UPDATE plantao SET de_plantao = true;


-- ---------------------------------------------------------------------
-- ALTERNATIVA: travar o que foi lido (FOR UPDATE)
-- ---------------------------------------------------------------------

-- [A] passo 1:
BEGIN;
SELECT * FROM plantao WHERE de_plantao FOR UPDATE;

-- [B] passo 2: (TRAVA)
BEGIN;
SELECT * FROM plantao WHERE de_plantao FOR UPDATE;

-- [A] passo 3:
UPDATE plantao SET de_plantao = false WHERE medico = 'Dra. Alice';
COMMIT;

-- [B] destravou e so ve o Bob. Sabe que nao pode sair.
-- [B] passo 4:
ROLLBACK;

UPDATE plantao SET de_plantao = true;


-- ---------------------------------------------------------------------
-- RESUMO
-- ---------------------------------------------------------------------
--                    | leitura muda | lost update | write skew
--  ------------------+--------------+-------------+-----------
--  READ COMMITTED    |   acontece   |  acontece   |  acontece
--  REPEATABLE READ   |     nao      |  vira erro  |  acontece
--  SERIALIZABLE      |     nao      |  vira erro  |  vira erro
--
-- Mais rigido = mais erros = mais "tentar de novo".
