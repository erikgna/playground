-- =====================================================================
-- 06_locks.sql  -  Locks: quem espera quem, e como enxergar isso
-- =====================================================================
--
-- O MVCC resolve LEITURA x ESCRITA sem travar ninguem.
-- Mas ESCRITA x ESCRITA na mesma linha precisa de fila: duas pessoas
-- nao podem criar a "proxima versao" da mesma linha ao mesmo tempo.
-- Para isso existem os LOCKS (travas).
--
-- Dois tipos que importam no dia a dia:
--
--   LOCK DE LINHA  -> pego por UPDATE, DELETE, SELECT ... FOR UPDATE.
--                     So trava AQUELA linha. Liberado no COMMIT/ROLLBACK.
--
--   LOCK DE TABELA -> TODO comando pega um. Os comuns (SELECT, UPDATE)
--                     pegam locks "fracos" que convivem entre si.
--                     DDL (ALTER TABLE, DROP, TRUNCATE) pega o mais forte,
--                     ACCESS EXCLUSIVE, que bloqueia ate SELECT.
--
-- Regra de ouro: lock so e liberado no FIM DA TRANSACAO.
-- Transacao longa = lock segurado por muito tempo = fila crescendo.
--
-- Abra TRES terminais [A], [B] e [C]. Rode NA ORDEM.
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: vendo um bloqueio acontecer
-- ---------------------------------------------------------------------

-- [A] passo 1: trava a conta 1 e "esquece" de fazer commit
BEGIN;
UPDATE contas SET saldo = saldo - 10 WHERE id = 1;

-- [B] passo 2: tenta mexer na mesma conta -> TRAVA
UPDATE contas SET saldo = saldo + 10 WHERE id = 1;

-- [C] passo 3: o "detetive". Quem esta esperando quem?
SELECT
    pid,
    state,
    wait_event_type,
    pg_blocking_pids(pid) AS bloqueado_por,
    now() - xact_start    AS transacao_aberta_ha,
    query
FROM pg_stat_activity
WHERE datname = 'banco' AND pid <> pg_backend_pid();
-- Voce vai ver:
--   [A] state = "idle in transaction"  <- abriu transacao e esta parado.
--       Esse estado em producao e um ALERTA VERMELHO.
--   [B] wait_event_type = "Lock", bloqueado_por = {pid de A}

-- [C] passo 4: os locks em si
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
-- granted = true  -> lock conseguido
-- granted = false -> lock ESPERANDO (e o de [B])
-- Repare que [B] espera um lock do tipo "transactionid": ele espera a
-- TRANSACAO de [A] terminar, porque so assim sabe qual versao vale.

-- [C] passo 5 (opcional): matar quem esta bloqueando
--   SELECT pg_terminate_backend(<pid de A>);
-- Em producao e isso que se faz com uma sessao "idle in transaction" esquecida.

-- [A] passo 6:
ROLLBACK;
-- [B] destrava na hora.


-- ---------------------------------------------------------------------
-- CENARIO 2: nao quero esperar para sempre
-- ---------------------------------------------------------------------

-- [A] passo 1:
BEGIN;
SELECT * FROM contas WHERE id = 1 FOR UPDATE;

-- [B] passo 2, opcao NOWAIT: erra na hora se estiver travado
BEGIN;
SELECT * FROM contas WHERE id = 1 FOR UPDATE NOWAIT;
-- ERROR:  could not obtain lock on row in relation "contas"
ROLLBACK;

-- [B] passo 3, opcao lock_timeout: espera no maximo X
BEGIN;
SET LOCAL lock_timeout = '2s';
SELECT * FROM contas WHERE id = 1 FOR UPDATE;
-- (espera 2 segundos)
-- ERROR:  canceling statement due to lock timeout
ROLLBACK;

-- [A] passo 4:
ROLLBACK;


-- ---------------------------------------------------------------------
-- CENARIO 3: SKIP LOCKED, a fila de trabalho
-- ---------------------------------------------------------------------
-- Varios workers querem pegar emails da fila. Se todos fizerem
-- "FOR UPDATE", o segundo espera o primeiro (um de cada vez = lento).
-- Com SKIP LOCKED, cada um PULA as linhas ja travadas e pega as proximas.

-- [A] passo 1: worker 1 pega 3 emails
BEGIN;
SELECT id, destino FROM fila_emails
WHERE NOT enviado
ORDER BY id
LIMIT 3
FOR UPDATE SKIP LOCKED;
-- ids 1, 2, 3

-- [B] passo 2: worker 2 pega 3 emails
BEGIN;
SELECT id, destino FROM fila_emails
WHERE NOT enviado
ORDER BY id
LIMIT 3
FOR UPDATE SKIP LOCKED;
-- ids 4, 5, 6  -> sem esperar e sem repetir!

-- [A] passo 3: "enviou" os emails
UPDATE fila_emails SET enviado = true WHERE id IN (1, 2, 3);
COMMIT;

-- [B] passo 4:
UPDATE fila_emails SET enviado = true WHERE id IN (4, 5, 6);
COMMIT;

-- Se um worker morrer no meio, o ROLLBACK automatico solta as linhas
-- e outro worker pega. E assim que libs como pg-boss (Node), Que (Ruby) e
-- Oban (Elixir) implementam filas em cima do Postgres.

UPDATE fila_emails SET enviado = false;


-- ---------------------------------------------------------------------
-- CENARIO 4: o ALTER TABLE que derruba a aplicacao
-- ---------------------------------------------------------------------
-- O mais perigoso em migrations. Acompanhe:

-- [A] passo 1: uma transacao qualquer lendo a tabela, ainda aberta
BEGIN;
SELECT * FROM contas WHERE id = 1;
-- [A] segura um lock FRACO (AccessShareLock) na tabela.

-- [B] passo 2: a migration. Precisa do lock MAIS FORTE (AccessExclusiveLock),
-- que nao convive com nenhum outro. Entao ESPERA [A].
ALTER TABLE contas ADD COLUMN apelido text;

-- [C] passo 3: um SELECT simples de um usuario qualquer
SELECT * FROM contas WHERE id = 2;
-- TRAVA!!! Mesmo sendo so leitura, e mesmo [A] sendo so leitura.
-- Motivo: a fila de locks e FIFO. O SELECT de [C] entra na fila
-- ATRAS do ALTER TABLE de [B]. Toda a aplicacao para de ler a tabela.

-- [A] passo 4:
COMMIT;
-- [B] roda o ALTER, depois [C] roda o SELECT.

-- Defesa em migrations: SEMPRE limitar a espera do lock.
--   SET lock_timeout = '3s';
--   ALTER TABLE contas ADD COLUMN apelido text;
-- Se nao conseguir em 3s, falha (e voce tenta de novo depois),
-- em vez de enfileirar a aplicacao inteira atras de voce.

ALTER TABLE contas DROP COLUMN IF EXISTS apelido;
