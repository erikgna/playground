-- =====================================================================
-- 02_falha_parcial_no_banco.sql - Tudo no MESMO banco
-- =====================================================================
-- Falha parcial = alguns passos aconteceram, outros nao.
-- Ex.: "cobrou, mas nao vendeu".
--
-- Se tudo esta no mesmo banco, a solucao e simples: TRANSACAO.
--
-- Resete e abra UM terminal:
--   docker exec pg-retries psql -U postgres -d loja -f /sql/01_setup.sql
--   docker exec -it pg-retries psql -U postgres -d loja
-- =====================================================================


-- ---------------------------------------------------------------------
-- PARTE 1: checkout SEM transacao
-- ---------------------------------------------------------------------
-- Sem BEGIN, cada comando e gravado na hora.
-- Ana compra uma camiseta. Estoque: ZERO.

-- passo 1: tira o dinheiro
UPDATE contas SET saldo = saldo - 100 WHERE id = 1;
-- gravado.

-- passo 2: baixa o estoque
UPDATE estoque SET quantidade = quantidade - 1 WHERE produto = 'camiseta';
-- ERROR: o estoque ficaria -1. Recusado.

-- passo 3: marcar como pago (nem chega aqui)

-- O estrago:
SELECT saldo FROM contas WHERE id = 1;
-- 900      <- Ana pagou
SELECT quantidade FROM estoque WHERE produto = 'camiseta';
-- 0        <- nada saiu do estoque
SELECT status FROM pedidos WHERE id = 2;
-- criado   <- pedido nao esta pago
--
-- E nenhum erro aparece depois. So quando a Ana reclamar.


-- ---------------------------------------------------------------------
-- PARTE 2: o mesmo checkout COM transacao
-- ---------------------------------------------------------------------
-- Transacao = tudo ou nada.
-- O saldo esta 900 por causa da parte 1.

BEGIN;

UPDATE contas SET saldo = saldo - 100 WHERE id = 1;
-- ainda NAO gravado.

UPDATE estoque SET quantidade = quantidade - 1 WHERE produto = 'camiseta';
-- ERROR

UPDATE pedidos SET status = 'pago' WHERE id = 2;
-- ERROR: current transaction is aborted
-- Depois de um erro, so resta ROLLBACK.

ROLLBACK;

SELECT saldo FROM contas WHERE id = 1;
-- 900. O desconto foi desfeito.
--
-- Regra: passos no mesmo banco? Mesma transacao.


-- ---------------------------------------------------------------------
-- PARTE 3: agora repetir e seguro
-- ---------------------------------------------------------------------
-- A tentativa que falhou nao deixou rastro.
-- Alguem repos o estoque e o cliente tentou de novo:

UPDATE estoque SET quantidade = 5 WHERE produto = 'camiseta';

BEGIN;
UPDATE contas  SET saldo = saldo - 100            WHERE id = 1;
UPDATE estoque SET quantidade = quantidade - 1    WHERE produto = 'camiseta';
UPDATE pedidos SET status = 'pago', atualizado_em = now()
 WHERE id = 2 AND status = 'criado';
-- UPDATE 1
COMMIT;

SELECT saldo FROM contas WHERE id = 1;                       -- 800.00
SELECT quantidade FROM estoque WHERE produto = 'camiseta';   -- 4
SELECT status FROM pedidos WHERE id = 2;                     -- pago

-- Repare no "AND status = 'criado'".
-- So muda se o pedido ainda estiver como esperado.
-- Rode de novo e veja:

BEGIN;
UPDATE contas  SET saldo = saldo - 100            WHERE id = 1;
UPDATE estoque SET quantidade = quantidade - 1    WHERE produto = 'camiseta';
UPDATE pedidos SET status = 'pago', atualizado_em = now()
 WHERE id = 2 AND status = 'criado';
-- UPDATE 0 <- ja estava pago. E uma repeticao!
ROLLBACK;

SELECT saldo FROM contas WHERE id = 1;                       -- 800.00, intacto

-- Dica: faca o UPDATE do pedido PRIMEIRO.
-- Se der 0, nem mexe no saldo.
