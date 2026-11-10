-- =====================================================================
-- 02_mvcc.sql - O Postgres nao sobrescreve, ele cria versoes
-- =====================================================================
-- Quando voce faz UPDATE, o Postgres:
--   1. marca a linha antiga como velha
--   2. escreve uma linha NOVA
--
-- Assim quem le continua vendo a antiga, e ninguem espera ninguem.
--
-- Toda linha tem colunas escondidas:
--   xmin -> qual transacao criou a linha
--   xmax -> qual transacao apagou/trocou a linha (0 = ninguem)
--   ctid -> onde a linha esta no disco (pagina, posicao)
-- =====================================================================


-- ---------------------------------------------------------------------
-- PARTE 1: as colunas escondidas (1 terminal)
-- ---------------------------------------------------------------------

-- Numero da transacao atual:
SELECT txid_current();

SELECT ctid, xmin, xmax, * FROM contas ORDER BY id;
-- ctid = (0,1), (0,2), (0,3) -> pagina 0, posicoes 1, 2, 3
-- xmin = igual nas 3         -> criadas pelo mesmo INSERT
-- xmax = 0                   -> ninguem apagou


-- ---------------------------------------------------------------------
-- PARTE 2: UPDATE cria uma linha nova (1 terminal)
-- ---------------------------------------------------------------------

UPDATE contas SET saldo = saldo + 1 WHERE id = 1;

SELECT ctid, xmin, xmax, * FROM contas ORDER BY id;
-- Conta 1: ctid mudou de (0,1) para (0,4). E outra linha!
-- A antiga ainda esta no disco, so que marcada como morta.

-- Mais updates, o ctid continua andando:
UPDATE contas SET saldo = saldo + 1 WHERE id = 1;
UPDATE contas SET saldo = saldo + 1 WHERE id = 1;
SELECT ctid, xmin, xmax, * FROM contas WHERE id = 1;

-- Quantas linhas mortas existem:
SELECT relname, n_live_tup AS vivas, n_dead_tup AS mortas
FROM pg_stat_user_tables
WHERE relname = 'contas';
-- (pode levar ~1 segundo para atualizar)

-- VACUUM limpa as linhas mortas.
VACUUM contas;

SELECT relname, n_live_tup AS vivas, n_dead_tup AS mortas
FROM pg_stat_user_tables
WHERE relname = 'contas';

-- Muito UPDATE = muito lixo. Se o VACUUM nao der conta,
-- a tabela incha e fica lenta.

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- PARTE 3: leitor e escritor juntos (2 TERMINAIS)
-- ---------------------------------------------------------------------
-- Abra [A] e [B]:
--   docker exec -it pg-mvcc psql -U postgres -d banco
-- Rode na ordem dos passos.
-- ---------------------------------------------------------------------

-- [A] passo 1: altera, SEM commit.
BEGIN;
UPDATE contas SET saldo = 500 WHERE id = 1;
SELECT ctid, xmin, xmax, saldo FROM contas WHERE id = 1;
-- [A] ve 500.

-- [B] passo 2: le a mesma conta.
SELECT ctid, xmin, xmax, saldo FROM contas WHERE id = 1;
-- [B] ve 1000! E respondeu na hora, sem esperar.
-- [B] le a versao antiga. Duas versoes existindo juntas.

-- [A] passo 3:
COMMIT;

-- [B] passo 4:
SELECT ctid, xmin, xmax, saldo FROM contas WHERE id = 1;
-- Agora [B] ve 500.

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- PARTE 4: ROLLBACK e instantaneo (1 terminal)
-- ---------------------------------------------------------------------
-- Nada foi sobrescrito. Desfazer = jogar a versao nova fora.

BEGIN;
UPDATE contas SET saldo = 0 WHERE id = 2;
SELECT saldo FROM contas WHERE id = 2;
ROLLBACK;
SELECT saldo FROM contas WHERE id = 2;
-- Voltou para 1000.
