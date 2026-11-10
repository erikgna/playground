-- =====================================================================
-- 06_locks.sql - Quem espera quem
-- =====================================================================
-- Ler e escrever ao mesmo tempo: ninguem espera (MVCC).
-- Escrever na MESMA linha ao mesmo tempo: um espera o outro (LOCK).
--
-- Dois tipos:
--   Lock de linha  -> UPDATE, DELETE, FOR UPDATE. Trava so a linha.
--   Lock de tabela -> todo comando pega. ALTER TABLE pega o mais
--                     forte, que bloqueia ate SELECT.
--
-- Lock so e solto no COMMIT ou ROLLBACK.
--
-- Abra [A], [B] e [C]. Rode na ordem.
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: vendo o bloqueio
-- ---------------------------------------------------------------------

-- [A] passo 1: altera e NAO faz commit
BEGIN;
UPDATE contas SET saldo = saldo - 10 WHERE id = 1;

-- [B] passo 2: mesma linha -> TRAVA
UPDATE contas SET saldo = saldo + 10 WHERE id = 1;

-- [C] passo 3: quem esta esperando quem?
SELECT
    pid,
    state,
    wait_event_type,
    pg_blocking_pids(pid) AS bloqueado_por,
    now() - xact_start    AS transacao_aberta_ha,
    query
FROM pg_stat_activity
WHERE datname = 'banco' AND pid <> pg_backend_pid();
-- [A]: "idle in transaction" = abriu e esqueceu. Em producao, e alerta!
-- [B]: esperando lock, bloqueado_por = pid de [A]

-- [C] passo 4: os locks
SELECT
    l.pid,
    l.locktype,
    l.mode,
    l.granted,
    c.relname
FROM pg_locks l
LEFT JOIN pg_class c ON c.oid = l.relation
WHERE l.pid IN (SELECT pid FROM pg_stat_activity WHERE datname = 'banco')
  AND l.pid <> pg_backend_pid()
ORDER BY l.pid, l.granted DESC;
-- granted = true  -> conseguiu o lock
-- granted = false -> esperando (e o [B])

-- [C] passo 5 (opcional): derrubar quem esta travando
--   SELECT pg_terminate_backend(<pid de A>);

-- [A] passo 6:
ROLLBACK;
-- [B] destrava.


-- ---------------------------------------------------------------------
-- CENARIO 2: nao quero esperar para sempre
-- ---------------------------------------------------------------------

-- [A] passo 1:
BEGIN;
SELECT * FROM contas WHERE id = 1 FOR UPDATE;

-- [B] passo 2: NOWAIT -> da erro na hora se estiver travado
BEGIN;
SELECT * FROM contas WHERE id = 1 FOR UPDATE NOWAIT;
-- ERROR: could not obtain lock
ROLLBACK;

-- [B] passo 3: lock_timeout -> espera no maximo 2s
BEGIN;
SET LOCAL lock_timeout = '2s';
SELECT * FROM contas WHERE id = 1 FOR UPDATE;
-- ERROR: canceling statement due to lock timeout
ROLLBACK;

-- [A] passo 4:
ROLLBACK;


-- ---------------------------------------------------------------------
-- CENARIO 3: SKIP LOCKED (fila de trabalho)
-- ---------------------------------------------------------------------
-- Varios workers pegando emails. Com SKIP LOCKED, cada um PULA
-- o que outro ja pegou. Ninguem espera, ninguem repete.

-- [A] passo 1: worker 1 pega 3
BEGIN;
SELECT id, destino FROM fila_emails
WHERE NOT enviado
ORDER BY id
LIMIT 3
FOR UPDATE SKIP LOCKED;
-- ids 1, 2, 3

-- [B] passo 2: worker 2 pega 3
BEGIN;
SELECT id, destino FROM fila_emails
WHERE NOT enviado
ORDER BY id
LIMIT 3
FOR UPDATE SKIP LOCKED;
-- ids 4, 5, 6. Sem esperar!

-- [A] passo 3:
UPDATE fila_emails SET enviado = true WHERE id IN (1, 2, 3);
COMMIT;

-- [B] passo 4:
UPDATE fila_emails SET enviado = true WHERE id IN (4, 5, 6);
COMMIT;

-- Se um worker morrer, as linhas sao soltas e outro pega.

UPDATE fila_emails SET enviado = false;


-- ---------------------------------------------------------------------
-- CENARIO 4: o ALTER TABLE que trava tudo
-- ---------------------------------------------------------------------

-- [A] passo 1: uma leitura com transacao aberta
BEGIN;
SELECT * FROM contas WHERE id = 1;

-- [B] passo 2: a migration. Precisa de acesso exclusivo. ESPERA [A].
ALTER TABLE contas ADD COLUMN apelido text;

-- [C] passo 3: um SELECT simples
SELECT * FROM contas WHERE id = 2;
-- TRAVA! Ele entra na fila ATRAS do ALTER TABLE.
-- Na pratica: a aplicacao inteira para de ler essa tabela.

-- [A] passo 4:
COMMIT;
-- [B] roda, depois [C] roda.

-- Defesa: limite a espera antes de migrations.
--   SET lock_timeout = '3s';
--   ALTER TABLE contas ADD COLUMN apelido text;
-- Se nao conseguir em 3s, desiste e voce tenta depois.

ALTER TABLE contas DROP COLUMN IF EXISTS apelido;
