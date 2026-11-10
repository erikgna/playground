-- =====================================================================
-- 07_deadlocks.sql - Dois esperando um pelo outro, para sempre
-- =====================================================================
-- Dois carros numa ponte estreita, cada um esperando o outro dar re.
--
--   [A] trava a linha 1 e quer a 2
--   [B] trava a linha 2 e quer a 1
--
-- O Postgres percebe (em ~1 segundo) e cancela um dos dois.
--
-- Abra [A] e [B]. Rode na ordem.
-- =====================================================================

SHOW deadlock_timeout;


-- ---------------------------------------------------------------------
-- CENARIO 1: provocando um deadlock
-- ---------------------------------------------------------------------
-- [A] transfere 100 da Ana (1) para o Bruno (2)
-- [B] transfere  50 do Bruno (2) para a Ana (1)

-- [A] passo 1: trava a linha 1
BEGIN;
UPDATE contas SET saldo = saldo - 100 WHERE id = 1;

-- [B] passo 2: trava a linha 2
BEGIN;
UPDATE contas SET saldo = saldo - 50 WHERE id = 2;

-- [A] passo 3: quer a linha 2 -> ESPERA [B]
UPDATE contas SET saldo = saldo + 100 WHERE id = 2;

-- [B] passo 4: quer a linha 1 -> ESPERA [A]. Ciclo!
UPDATE contas SET saldo = saldo + 50 WHERE id = 1;

-- Depois de ~1s, um dos dois recebe:
--   ERROR: deadlock detected

-- No terminal com ERRO:
ROLLBACK;
-- No outro:
COMMIT;

SELECT * FROM contas ORDER BY id;
-- So uma transferencia aconteceu. A outra precisa ser repetida.

UPDATE contas SET saldo = 1000;


-- ---------------------------------------------------------------------
-- O deadlock aparece no log
-- ---------------------------------------------------------------------
-- No terminal normal (fora do psql):
--   docker logs pg-mvcc 2>&1 | grep -A 6 deadlock

-- Quantos deadlocks ja aconteceram:
SELECT datname, deadlocks FROM pg_stat_database WHERE datname = 'banco';


-- ---------------------------------------------------------------------
-- CENARIO 2: a correcao -> travar sempre na MESMA ORDEM
-- ---------------------------------------------------------------------
-- Se todo mundo trava na mesma ordem (menor id primeiro),
-- nao tem como formar ciclo. Quem chega depois so espera.

-- [A] passo 1: trava 1 e 2, em ordem
BEGIN;
SELECT id FROM contas WHERE id IN (1, 2) ORDER BY id FOR UPDATE;

-- [B] passo 2: tenta travar 1 e 2, na mesma ordem. Espera. Sem ciclo.
BEGIN;
SELECT id FROM contas WHERE id IN (1, 2) ORDER BY id FOR UPDATE;

-- [A] passo 3:
UPDATE contas SET saldo = saldo - 100 WHERE id = 1;
UPDATE contas SET saldo = saldo + 100 WHERE id = 2;
COMMIT;

-- [B] destravou. Passo 4:
UPDATE contas SET saldo = saldo - 50 WHERE id = 2;
UPDATE contas SET saldo = saldo + 50 WHERE id = 1;
COMMIT;

SELECT * FROM contas ORDER BY id;
-- Ana 950, Bruno 1050. As duas funcionaram.

UPDATE contas SET saldo = 1000;


-- ---------------------------------------------------------------------
-- COMO EVITAR
-- ---------------------------------------------------------------------
-- 1. Trave sempre na mesma ordem.
-- 2. Transacoes curtas. Nada de chamar API dentro.
-- 3. Mesmo assim pode acontecer: trate o erro 40P01 tentando de novo.
