-- =====================================================================
-- 07_deadlocks.sql  -  Deadlock: dois esperando um pelo outro, para sempre
-- =====================================================================
--
-- Analogia: dois carros numa ponte de uma pista so, vindo de lados
-- opostos. Cada um espera o outro dar re. Ninguem da. Travou.
--
-- No banco:
--   [A] trava a linha 1 e quer a linha 2
--   [B] trava a linha 2 e quer a linha 1
--   [A] espera [B], [B] espera [A]. Ninguem nunca vai terminar.
--
-- O Postgres tem um "juiz": se uma transacao fica esperando lock por
-- mais de deadlock_timeout (padrao 1 segundo), ele procura um ciclo
-- de espera. Achou? Mata UMA das transacoes (a vitima) para a outra
-- seguir.
--
-- Abra DOIS terminais [A] e [B]. Rode NA ORDEM.
-- =====================================================================

SHOW deadlock_timeout;


-- ---------------------------------------------------------------------
-- CENARIO 1: provocando um deadlock
-- ---------------------------------------------------------------------
-- [A] transfere 100 da Ana (1) para o Bruno (2)
-- [B] transfere  50 do Bruno (2) para a Ana (1)
-- Cada transferencia: tira de um, coloca no outro.

-- [A] passo 1: tira da Ana  -> trava a linha 1
BEGIN;
UPDATE contas SET saldo = saldo - 100 WHERE id = 1;

-- [B] passo 2: tira do Bruno -> trava a linha 2
BEGIN;
UPDATE contas SET saldo = saldo - 50 WHERE id = 2;

-- [A] passo 3: coloca no Bruno -> precisa da linha 2, que e de [B]. ESPERA.
UPDATE contas SET saldo = saldo + 100 WHERE id = 2;

-- [B] passo 4: coloca na Ana -> precisa da linha 1, que e de [A]. CICLO!
UPDATE contas SET saldo = saldo + 50 WHERE id = 1;

-- Depois de ~1 segundo, UM dos dois recebe:
--
--   ERROR:  deadlock detected
--   DETAIL:  Process 123 waits for ShareLock on transaction 800;
--            blocked by process 456.
--            Process 456 waits for ShareLock on transaction 801;
--            blocked by process 123.
--   HINT:  See server log for query details.
--
-- A vitima tem a transacao abortada. O outro destrava e segue.

-- No terminal que deu ERRO:
ROLLBACK;
-- No terminal que NAO deu erro:
COMMIT;

SELECT * FROM contas ORDER BY id;
-- So UMA transferencia aconteceu. A outra a aplicacao precisa repetir
-- (deadlock tem SQLSTATE 40P01, e tambem e caso de retry).

UPDATE contas SET saldo = 1000;


-- ---------------------------------------------------------------------
-- O deadlock fica registrado no log do servidor
-- ---------------------------------------------------------------------
-- No seu terminal normal (fora do psql):
--   docker logs pg-mvcc 2>&1 | grep -A 6 deadlock
-- Aparece o texto completo das duas queries envolvidas.
-- Em producao, e assim que se investiga um deadlock depois que aconteceu.

-- Contador de deadlocks do banco desde que ele subiu:
SELECT datname, deadlocks FROM pg_stat_database WHERE datname = 'banco';


-- ---------------------------------------------------------------------
-- CENARIO 2: a correcao -> sempre travar na MESMA ORDEM
-- ---------------------------------------------------------------------
-- Deadlock so existe se houver ciclo. Se TODO MUNDO trava as linhas
-- na mesma ordem (por exemplo, menor id primeiro), nao tem como
-- formar ciclo: quem chegar depois so espera na fila.
--
-- Na transferencia, antes de alterar, trava as duas contas de uma vez,
-- ordenadas por id:

-- [A] passo 1: transfere 100 de 1 para 2
BEGIN;
SELECT id FROM contas WHERE id IN (1, 2) ORDER BY id FOR UPDATE;

-- [B] passo 2: transfere 50 de 2 para 1. Trava as MESMAS linhas,
-- na MESMA ordem (1 depois 2). Fica esperando na linha 1. Sem ciclo.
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
-- Ana 950, Bruno 1050. As duas transferencias funcionaram.

UPDATE contas SET saldo = 1000;


-- ---------------------------------------------------------------------
-- COMO EVITAR DEADLOCKS (checklist)
-- ---------------------------------------------------------------------
-- 1. Travar recursos sempre na mesma ordem (ordenar por id).
-- 2. Transacoes curtas: nada de chamada HTTP ou fila dentro do BEGIN.
-- 3. Atualizacoes em lote com ORDER BY:
--      UPDATE ... WHERE id IN (SELECT id FROM ... ORDER BY id FOR UPDATE)
-- 4. Mesmo assim, deadlock pode acontecer. Trate o erro 40P01 com retry.
