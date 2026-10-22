-- =====================================================================
-- 03_read_committed.sql  -  Nivel de isolamento padrao e seus problemas
-- =====================================================================
--
-- O que e "isolamento"?
--   E o quanto uma transacao enxerga das mudancas de OUTRAS transacoes
--   que estao rodando ao mesmo tempo.
--
-- O Postgres tem 3 niveis (do mais "solto" para o mais "rigido"):
--
--   READ COMMITTED   (PADRAO) -> cada COMANDO ve uma foto nova do banco
--   REPEATABLE READ          -> a TRANSACAO INTEIRA ve uma foto so
--   SERIALIZABLE             -> como se as transacoes rodassem uma de
--                               cada vez, em fila
--
-- "Foto" aqui = snapshot. E a lista de quais transacoes ja tinham feito
-- commit no momento em que a foto foi tirada. Com o MVCC (licao 02),
-- o Postgres usa essa foto para escolher qual VERSAO da linha mostrar.
--
-- Nesta licao vamos ver o READ COMMITTED e dois problemas dele:
--   1. Non-repeatable read (leitura que muda no meio da transacao)
--   2. Lost update (atualizacao perdida)  <- o bug mais comum em producao
--
-- Abra DOIS terminais [A] e [B]:
--   docker exec -it pg-mvcc psql -U postgres -d banco
-- Rode os passos NA ORDEM dos numeros.
-- =====================================================================

-- Confira o nivel atual (deve ser "read committed"):
SHOW transaction_isolation;


-- ---------------------------------------------------------------------
-- CENARIO 1: Non-repeatable read
-- ---------------------------------------------------------------------
-- Situacao: um relatorio le o saldo da Ana duas vezes na mesma transacao.
-- No meio, alguem faz um saque.

-- [A] passo 1:
BEGIN;
SELECT saldo FROM contas WHERE id = 1;
-- 1000

-- [B] passo 2: saque de 300, com commit imediato (sem BEGIN = autocommit).
UPDATE contas SET saldo = saldo - 300 WHERE id = 1;

-- [A] passo 3: le de novo, DENTRO da mesma transacao.
SELECT saldo FROM contas WHERE id = 1;
-- 700 !!!
-- A mesma pergunta, na mesma transacao, deu respostas diferentes.
-- Isso e "non-repeatable read": a leitura nao se repete.
-- Motivo: no READ COMMITTED cada SELECT tira uma foto NOVA,
-- e a foto nova ja inclui o commit de [B].
COMMIT;

-- E isso e ruim? Depende. Para um relatorio que soma varias contas,
-- sim: voce pode somar metade das contas antes de uma transferencia
-- e metade depois, e o total fica errado.

-- Volta ao normal:
UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- CENARIO 2: Lost update  (atualizacao perdida)
-- ---------------------------------------------------------------------
-- Situacao classica de aplicacao web:
--   1. a aplicacao LE o saldo
--   2. calcula o novo saldo NO CODIGO (Java, Node, Python...)
--   3. ESCREVE o valor calculado
--
-- Duas requisicoes fazendo deposito de 100 ao mesmo tempo:

-- [A] passo 1: le o saldo (a aplicacao guarda 1000 numa variavel)
BEGIN;
SELECT saldo FROM contas WHERE id = 1;

-- [B] passo 2: a outra requisicao tambem le (guarda 1000 numa variavel)
BEGIN;
SELECT saldo FROM contas WHERE id = 1;

-- [A] passo 3: calculou 1000 + 100 = 1100 no codigo e grava
UPDATE contas SET saldo = 1100 WHERE id = 1;
COMMIT;

-- [B] passo 4: calculou 1000 + 100 = 1100 no codigo e grava
UPDATE contas SET saldo = 1100 WHERE id = 1;
COMMIT;

-- Qualquer terminal, passo 5:
SELECT saldo FROM contas WHERE id = 1;
-- 1100 !!!  Deveria ser 1200. Um deposito de 100 SUMIU.
-- O banco nao deu erro nenhum. Esse e o perigo.

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- COMO CORRIGIR O LOST UPDATE (3 jeitos)
-- ---------------------------------------------------------------------

-- JEITO 1: fazer a conta DENTRO do SQL (atomico).
--   UPDATE contas SET saldo = saldo + 100 WHERE id = 1;
-- O "saldo + 100" e calculado sobre o valor mais recente.
-- Se [B] tentar atualizar a mesma linha enquanto [A] nao fez commit,
-- [B] ESPERA (lock de linha, licao 06). Quando [A] faz commit,
-- o READ COMMITTED faz [B] RELER a linha atualizada e aplicar o +100
-- em cima de 1100. Resultado: 1200. Correto.
--
-- Teste:
-- [A] passo 1:
BEGIN;
UPDATE contas SET saldo = saldo + 100 WHERE id = 1;
-- [B] passo 2 (vai TRAVAR esperando [A], isso e o esperado):
UPDATE contas SET saldo = saldo + 100 WHERE id = 1;
-- [A] passo 3: (assim que rodar, [B] destrava sozinho)
COMMIT;
-- qualquer terminal, passo 4:
SELECT saldo FROM contas WHERE id = 1;
-- 1200. Correto.

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- JEITO 2: SELECT ... FOR UPDATE (lock pessimista).
-- "Vou ler e ja aviso que vou alterar. Ninguem mais mexe ate eu terminar."
--
-- [A] passo 1:
BEGIN;
SELECT saldo FROM contas WHERE id = 1 FOR UPDATE;
-- [B] passo 2 (TRAVA aqui, esperando [A]):
BEGIN;
SELECT saldo FROM contas WHERE id = 1 FOR UPDATE;
-- [A] passo 3:
UPDATE contas SET saldo = 1100 WHERE id = 1;
COMMIT;
-- [B] destravou e leu 1100 (nao 1000). Passo 4:
UPDATE contas SET saldo = 1200 WHERE id = 1;
COMMIT;
SELECT saldo FROM contas WHERE id = 1;
-- 1200. Correto.

UPDATE contas SET saldo = 1000 WHERE id = 1;


-- JEITO 3: lock otimista com coluna de versao.
-- Nao trava ninguem. Na hora de gravar, confere se ninguem mudou:
--
--   UPDATE contas SET saldo = 1100, versao = versao + 1
--   WHERE id = 1 AND versao = <versao que eu li>;
--
-- Se outro gravou antes, a versao mudou, o UPDATE afeta 0 linhas
-- e a aplicacao sabe que precisa ler de novo e tentar outra vez.
-- (Nao criamos a coluna versao aqui, mas e o padrao de ORMs como
-- Hibernate @Version e TypeORM @VersionColumn.)
--
-- Outro jeito, o 4o, e subir o isolamento: licao 04.
