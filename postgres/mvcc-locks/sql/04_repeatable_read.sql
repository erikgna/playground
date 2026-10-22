-- =====================================================================
-- 04_repeatable_read.sql  -  Uma foto so para a transacao inteira
-- =====================================================================
--
-- No REPEATABLE READ a foto (snapshot) e tirada no PRIMEIRO comando
-- da transacao e usada ate o COMMIT. Tudo que outras transacoes
-- confirmarem depois disso e INVISIVEL para voce.
--
-- Ganho: leituras consistentes. Bom para relatorios e backups
--        (o pg_dump usa exatamente isso).
-- Custo: se voce tentar ALTERAR uma linha que outro alterou depois
--        da sua foto, o Postgres NAO deixa. Ele aborta sua transacao
--        com erro de serializacao, e a aplicacao precisa tentar de novo.
--
-- Abra DOIS terminais [A] e [B]. Rode os passos NA ORDEM.
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: o non-repeatable read da licao 03 nao acontece mais
-- ---------------------------------------------------------------------

-- [A] passo 1:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT saldo FROM contas WHERE id = 1;
-- 1000  (a foto foi tirada AGORA)

-- [B] passo 2: saque de 300 com commit
UPDATE contas SET saldo = saldo - 300 WHERE id = 1;

-- [A] passo 3:
SELECT saldo FROM contas WHERE id = 1;
-- 1000 !!!  [A] continua vendo a foto antiga. A leitura se repete.
-- (Na licao 03, com READ COMMITTED, aqui dava 700.)
COMMIT;

-- [A] passo 4: transacao nova = foto nova
SELECT saldo FROM contas WHERE id = 1;
-- 700

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- CENARIO 2: o lost update vira ERRO (em vez de sumir dinheiro)
-- ---------------------------------------------------------------------
-- Mesmo cenario da licao 03, agora em REPEATABLE READ.

-- [A] passo 1:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT saldo FROM contas WHERE id = 1;

-- [B] passo 2:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT saldo FROM contas WHERE id = 1;

-- [A] passo 3:
UPDATE contas SET saldo = 1100 WHERE id = 1;

-- [B] passo 4: (TRAVA, esperando [A] decidir)
UPDATE contas SET saldo = 1100 WHERE id = 1;

-- [A] passo 5:
COMMIT;

-- [B] destrava e recebe:
--   ERROR:  could not serialize access due to concurrent update
--
-- Traducao: "a linha que voce quer alterar mudou depois da sua foto.
-- Seu calculo foi feito com dado velho. Nao vou deixar gravar."
--
-- [B] passo 6: a transacao de [B] esta abortada, so resta:
ROLLBACK;

SELECT saldo FROM contas WHERE id = 1;
-- 1100. Nenhum deposito sumiu "em silencio". [B] sabe que falhou.
--
-- REGRA IMPORTANTE: quem usa REPEATABLE READ ou SERIALIZABLE
-- PRECISA ter retry na aplicacao. O erro tem SQLSTATE 40001
-- (serialization_failure). A aplicacao captura esse codigo e
-- repete a transacao INTEIRA do zero (lendo de novo).

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- CENARIO 3: phantom read (linhas fantasmas) tambem nao acontece
-- ---------------------------------------------------------------------
-- "Phantom" = uma linha NOVA que aparece numa consulta repetida.
-- O padrao SQL permite isso no REPEATABLE READ, mas o Postgres
-- e mais rigido que o padrao e NAO permite.

-- [A] passo 1:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT count(*), sum(saldo) FROM contas;
-- 3 contas, 3000

-- [B] passo 2:
INSERT INTO contas VALUES (4, 'Diego', 500);

-- [A] passo 3:
SELECT count(*), sum(saldo) FROM contas;
-- continua 3 contas, 3000. Diego e invisivel para [A].
COMMIT;

SELECT count(*), sum(saldo) FROM contas;
-- 4 contas, 3500

DELETE FROM contas WHERE id = 4;
