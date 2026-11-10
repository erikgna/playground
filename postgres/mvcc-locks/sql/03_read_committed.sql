-- =====================================================================
-- 03_read_committed.sql - O nivel padrao e seus problemas
-- =====================================================================
-- Isolamento = o quanto voce enxerga do que os OUTROS estao fazendo.
--
--   READ COMMITTED  (padrao) -> foto nova a cada comando
--   REPEATABLE READ          -> uma foto so para a transacao toda
--   SERIALIZABLE             -> como se cada um rodasse sozinho
--
-- Aqui vemos 2 problemas do READ COMMITTED:
--   1. a leitura muda no meio da transacao
--   2. lost update (um deposito some)  <- o bug mais comum
--
-- Abra [A] e [B]. Rode na ordem.
-- =====================================================================

-- Deve mostrar "read committed":
SHOW transaction_isolation;


-- ---------------------------------------------------------------------
-- CENARIO 1: a leitura muda no meio
-- ---------------------------------------------------------------------

-- [A] passo 1:
BEGIN;
SELECT saldo FROM contas WHERE id = 1;
-- 1000

-- [B] passo 2: saque de 300 (sem BEGIN = confirma na hora)
UPDATE contas SET saldo = saldo - 300 WHERE id = 1;

-- [A] passo 3: le de novo
SELECT saldo FROM contas WHERE id = 1;
-- 700! Mesma pergunta, mesma transacao, resposta diferente.
COMMIT;

-- Problema real: um relatorio que soma contas pode somar
-- metade antes e metade depois de uma transferencia.

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- CENARIO 2: lost update (deposito some)
-- ---------------------------------------------------------------------
-- Jeito comum de fazer em aplicacao:
--   1. le o saldo
--   2. calcula no codigo
--   3. grava o resultado
--
-- Duas requisicoes depositando 100 ao mesmo tempo:

-- [A] passo 1: le 1000
BEGIN;
SELECT saldo FROM contas WHERE id = 1;

-- [B] passo 2: tambem le 1000
BEGIN;
SELECT saldo FROM contas WHERE id = 1;

-- [A] passo 3: 1000 + 100 = 1100
UPDATE contas SET saldo = 1100 WHERE id = 1;
COMMIT;

-- [B] passo 4: 1000 + 100 = 1100
UPDATE contas SET saldo = 1100 WHERE id = 1;
COMMIT;

-- passo 5:
SELECT saldo FROM contas WHERE id = 1;
-- 1100! Deveria ser 1200. Um deposito sumiu, sem nenhum erro.

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- COMO CORRIGIR (3 jeitos)
-- ---------------------------------------------------------------------

-- JEITO 1: fazer a conta no SQL.
-- O banco soma em cima do valor mais novo.

-- [A] passo 1:
BEGIN;
UPDATE contas SET saldo = saldo + 100 WHERE id = 1;
-- [B] passo 2 (vai TRAVAR esperando [A], e normal):
UPDATE contas SET saldo = saldo + 100 WHERE id = 1;
-- [A] passo 3 ([B] destrava sozinho):
COMMIT;
-- passo 4:
SELECT saldo FROM contas WHERE id = 1;
-- 1200. Certo.

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- JEITO 2: SELECT ... FOR UPDATE.
-- "Vou ler e ja travo. Ninguem mexe ate eu terminar."

-- [A] passo 1:
BEGIN;
SELECT saldo FROM contas WHERE id = 1 FOR UPDATE;
-- [B] passo 2 (TRAVA):
BEGIN;
SELECT saldo FROM contas WHERE id = 1 FOR UPDATE;
-- [A] passo 3:
UPDATE contas SET saldo = 1100 WHERE id = 1;
COMMIT;
-- [B] destravou e leu 1100. Passo 4:
UPDATE contas SET saldo = 1200 WHERE id = 1;
COMMIT;
SELECT saldo FROM contas WHERE id = 1;
-- 1200. Certo.

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- JEITO 3: coluna de versao (nao trava ninguem).
--
--   UPDATE contas SET saldo = 1100, versao = versao + 1
--   WHERE id = 1 AND versao = <versao que eu li>;
--
-- Se alguem gravou antes, a versao mudou e o UPDATE nao muda nada.
-- A aplicacao percebe e tenta de novo.
