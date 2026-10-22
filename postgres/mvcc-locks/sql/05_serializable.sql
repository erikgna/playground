-- =====================================================================
-- 05_serializable.sql  -  Write skew: o bug que o REPEATABLE READ deixa
-- =====================================================================
--
-- O REPEATABLE READ protege quando duas transacoes alteram a MESMA linha.
-- Mas e quando cada uma altera uma linha DIFERENTE, baseada numa
-- leitura que a outra invalida? Isso se chama WRITE SKEW.
--
-- Historia (classica nos livros):
--   Hospital. Regra: "pelo menos 1 medico de plantao".
--   Alice e Bob estao de plantao. Os dois se sentem mal e, AO MESMO
--   TEMPO, abrem o sistema para pedir para sair.
--   O sistema faz:
--     1. conta quantos medicos estao de plantao
--     2. se for >= 2, deixa sair (sobra pelo menos 1)
--
-- Abra DOIS terminais [A] (Alice) e [B] (Bob). Rode NA ORDEM.
-- =====================================================================


-- ---------------------------------------------------------------------
-- TENTATIVA 1: REPEATABLE READ  -> a regra e violada
-- ---------------------------------------------------------------------

-- [A] passo 1:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT count(*) FROM plantao WHERE de_plantao;
-- 2 -> "ok, posso sair"

-- [B] passo 2:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT count(*) FROM plantao WHERE de_plantao;
-- 2 -> "ok, posso sair"

-- [A] passo 3:
UPDATE plantao SET de_plantao = false WHERE medico = 'Dra. Alice';
COMMIT;

-- [B] passo 4: (nao trava! e uma linha DIFERENTE da de Alice)
UPDATE plantao SET de_plantao = false WHERE medico = 'Dr. Bob';
COMMIT;

-- Qualquer terminal, passo 5:
SELECT * FROM plantao;
-- Ninguem de plantao!!! A regra foi violada sem nenhum erro.
-- Cada um leu "2", cada um alterou SO a sua linha,
-- e nenhuma linha teve conflito direto.

UPDATE plantao SET de_plantao = true;


-- ---------------------------------------------------------------------
-- TENTATIVA 2: SERIALIZABLE  -> o Postgres detecta e aborta
-- ---------------------------------------------------------------------
-- No SERIALIZABLE o Postgres tambem anota O QUE CADA UM LEU
-- (os chamados "SIRead locks", que nao bloqueiam ninguem, so marcam).
-- Se ele perceber que o resultado final nao poderia acontecer
-- rodando as transacoes uma de cada vez, ele aborta uma delas.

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
-- ERROR:  could not serialize access due to read/write dependencies
--         among transactions
-- (dependendo do momento, o erro pode vir no UPDATE ou no COMMIT)
ROLLBACK;

SELECT * FROM plantao;
-- Bob continua de plantao. A regra foi respeitada.
-- Bob recebe o erro 40001, a aplicacao faz retry, le "1" e
-- responde "voce nao pode sair".

UPDATE plantao SET de_plantao = true;


-- ---------------------------------------------------------------------
-- ALTERNATIVA SEM SERIALIZABLE: travar o que foi lido
-- ---------------------------------------------------------------------
-- Em READ COMMITTED, travando as linhas lidas com FOR UPDATE,
-- a segunda transacao espera a primeira terminar e le o valor novo.

-- [A] passo 1:
BEGIN;
SELECT * FROM plantao WHERE de_plantao FOR UPDATE;

-- [B] passo 2: (TRAVA, esperando [A])
BEGIN;
SELECT * FROM plantao WHERE de_plantao FOR UPDATE;

-- [A] passo 3:
UPDATE plantao SET de_plantao = false WHERE medico = 'Dra. Alice';
COMMIT;

-- [B] destravou e so ve 1 linha (Bob). A aplicacao sabe que nao pode sair.
-- [B] passo 4:
ROLLBACK;

UPDATE plantao SET de_plantao = true;


-- ---------------------------------------------------------------------
-- RESUMO DOS NIVEIS NO POSTGRES
-- ---------------------------------------------------------------------
--
--                       | non-repeatable | phantom | lost update | write skew
--  ---------------------+----------------+---------+-------------+-----------
--  READ COMMITTED       |    acontece    | acontece|  acontece*  |  acontece
--  REPEATABLE READ      |      nao       |   nao   |  vira erro  |  acontece
--  SERIALIZABLE         |      nao       |   nao   |  vira erro  |  vira erro
--
--  * quando a conta e feita na aplicacao (ler -> calcular -> gravar)
--
-- Quanto mais rigido, mais erros 40001 e mais retries.
-- Existe ainda o READ UNCOMMITTED, mas no Postgres ele se comporta
-- igual ao READ COMMITTED: nunca se le dado sem commit (dirty read).
