-- =====================================================================
-- 04_repeatable_read.sql - Uma foto so para a transacao toda
-- =====================================================================
-- A foto e tirada no 1o comando e vale ate o COMMIT.
-- O que os outros fizerem depois, voce nao ve.
--
-- Bom: leituras consistentes (otimo para relatorios).
-- Custo: se voce tentar alterar algo que mudou depois da sua foto,
--        da ERRO. A aplicacao precisa tentar de novo.
--
-- Abra [A] e [B]. Rode na ordem.
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: a leitura nao muda mais
-- ---------------------------------------------------------------------

-- [A] passo 1:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT saldo FROM contas WHERE id = 1;
-- 1000

-- [B] passo 2: saque de 300
UPDATE contas SET saldo = saldo - 300 WHERE id = 1;

-- [A] passo 3:
SELECT saldo FROM contas WHERE id = 1;
-- 1000! [A] continua vendo a foto antiga.
COMMIT;

-- [A] passo 4: transacao nova = foto nova
SELECT saldo FROM contas WHERE id = 1;
-- 700

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- CENARIO 2: lost update vira ERRO
-- ---------------------------------------------------------------------

-- [A] passo 1:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT saldo FROM contas WHERE id = 1;

-- [B] passo 2:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT saldo FROM contas WHERE id = 1;

-- [A] passo 3:
UPDATE contas SET saldo = 1100 WHERE id = 1;

-- [B] passo 4: (TRAVA)
UPDATE contas SET saldo = 1100 WHERE id = 1;

-- [A] passo 5:
COMMIT;

-- [B] recebe:
--   ERROR: could not serialize access due to concurrent update
-- Ou seja: "voce calculou com dado velho, nao vou gravar".

-- [B] passo 6:
ROLLBACK;

SELECT saldo FROM contas WHERE id = 1;
-- 1100. Nenhum deposito sumiu em silencio. [B] sabe que falhou.
--
-- IMPORTANTE: com esse nivel, a aplicacao PRECISA tentar de novo
-- quando receber o erro 40001.

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- CENARIO 3: linha nova tambem nao aparece
-- ---------------------------------------------------------------------

-- [A] passo 1:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT count(*), sum(saldo) FROM contas;
-- 3 contas, 3000

-- [B] passo 2:
INSERT INTO contas VALUES (4, 'Diego', 500);

-- [A] passo 3:
SELECT count(*), sum(saldo) FROM contas;
-- Ainda 3 contas. [A] nao ve o Diego.
COMMIT;

SELECT count(*), sum(saldo) FROM contas;
-- 4 contas, 3500

DELETE FROM contas WHERE id = 4;
