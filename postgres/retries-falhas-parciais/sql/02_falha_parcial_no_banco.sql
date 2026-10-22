-- =====================================================================
-- 02_falha_parcial_no_banco.sql  -  Quando tudo esta no MESMO banco
-- =====================================================================
--
-- FALHA PARCIAL = uma operacao com varios passos que para no meio.
-- Alguns passos aconteceram, outros nao. O sistema fica num estado
-- que NUNCA deveria existir, por exemplo: "cobrou, mas nao vendeu".
--
-- Nesta licao todos os passos estao no mesmo Postgres. A boa noticia:
-- aqui o problema tem uma solucao completa, a TRANSACAO.
--
-- Resete e abra UM terminal:
--   docker exec pg-retries psql -U postgres -d loja -f /sql/01_setup.sql
--   docker exec -it pg-retries psql -U postgres -d loja
-- =====================================================================


-- ---------------------------------------------------------------------
-- PARTE 1: o checkout SEM transacao
-- ---------------------------------------------------------------------
-- O psql, por padrao, esta em "autocommit": cada comando e confirmado
-- sozinho, na hora. E o mesmo que acontece num codigo que chama
-- repo.save() tres vezes seguidas sem abrir transacao.
--
-- Pedido 2: a Ana compra uma camiseta. O estoque de camiseta e ZERO.

-- passo 1: debita o saldo
UPDATE contas SET saldo = saldo - 100 WHERE id = 1;
-- UPDATE 1   (ja esta gravado, para sempre)

-- passo 2: baixa o estoque
UPDATE estoque SET quantidade = quantidade - 1 WHERE produto = 'camiseta';
-- ERROR: new row for relation "estoque" violates check constraint
-- O estoque ficaria -1, o CHECK recusou. Ate aqui, tudo "certo"...

-- passo 3: marca o pedido como pago
-- (o codigo nem chegaria aqui, porque o passo 2 deu erro)

-- Agora olhe o estrago:
SELECT saldo FROM contas WHERE id = 1;
-- 900.00     <- a Ana pagou
SELECT quantidade FROM estoque WHERE produto = 'camiseta';
-- 0          <- mas nada saiu do estoque
SELECT status FROM pedidos WHERE id = 2;
-- criado     <- e o pedido nem esta pago
--
-- Este e o pior tipo de falha: NENHUM erro aparece depois.
-- O sistema continua rodando, so que com dinheiro "sumido".
-- Alguem so vai descobrir quando a Ana reclamar.


-- ---------------------------------------------------------------------
-- PARTE 2: o mesmo checkout DENTRO de uma transacao
-- ---------------------------------------------------------------------
-- Uma transacao e um "tudo ou nada": ou TODOS os passos sao gravados
-- (COMMIT), ou NENHUM e (ROLLBACK). Nunca fica pela metade.
--
-- O saldo agora esta em 900 por causa da parte 1. Guarde esse numero.

BEGIN;

UPDATE contas SET saldo = saldo - 100 WHERE id = 1;
-- UPDATE 1   (ainda NAO esta gravado: so esta "rascunhado")

UPDATE estoque SET quantidade = quantidade - 1 WHERE produto = 'camiseta';
-- ERROR: ... violates check constraint

UPDATE pedidos SET status = 'pago' WHERE id = 2;
-- ERROR: current transaction is aborted, commands ignored until end of transaction block
-- Depois de um erro, o Postgres se recusa a continuar. A transacao
-- esta "envenenada": a unica saida e ROLLBACK.

ROLLBACK;

SELECT saldo FROM contas WHERE id = 1;
-- 900.00     <- continua 900. O debito da parte 2 foi desfeito.
--
-- Essa e a regra numero 1 de falha parcial:
-- SE TODOS OS PASSOS ESTAO NO MESMO BANCO, COLOQUE-OS NA MESMA TRANSACAO.
-- No NestJS/TypeORM: dataSource.transaction(async (manager) => { ... })
-- No Prisma: prisma.$transaction([...])


-- ---------------------------------------------------------------------
-- PARTE 3: e o retry? Agora ele e seguro
-- ---------------------------------------------------------------------
-- Como a transacao falhada nao deixou rastro, repetir e seguro: o
-- banco esta exatamente como antes da tentativa.
--
-- Simule que alguem repos o estoque e o cliente tentou de novo:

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
--
-- Repare no "AND status = 'criado'" do ultimo UPDATE. Ele e um
-- "UPDATE condicional": so muda o pedido se ele ainda estiver no estado
-- esperado. Rode o mesmo bloco de novo (BEGIN ... COMMIT) e veja:
--   o UPDATE de pedidos devolve UPDATE 0.
-- No codigo, "0 linhas afetadas" significa "alguem ja fez isso".
-- A aplicacao deve entao dar ROLLBACK, senao o saldo e o estoque
-- seriam debitados de novo. Faca o teste:

BEGIN;
UPDATE contas  SET saldo = saldo - 100            WHERE id = 1;
UPDATE estoque SET quantidade = quantidade - 1    WHERE produto = 'camiseta';
UPDATE pedidos SET status = 'pago', atualizado_em = now()
 WHERE id = 2 AND status = 'criado';
-- UPDATE 0   <- o pedido ja estava pago. E uma duplicata!
ROLLBACK;

SELECT saldo FROM contas WHERE id = 1;                       -- 800.00, intacto
--
-- Melhor ainda: faca o UPDATE condicional PRIMEIRO. Se ele devolver 0,
-- nem toque no saldo. "Reivindique" o pedido antes de mexer no resto.
