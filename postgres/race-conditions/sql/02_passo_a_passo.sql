-- =====================================================================
-- 02_passo_a_passo.sql  -  A corrida em camera lenta, com DOIS terminais
-- =====================================================================
--
-- O corrida.sh mostra o RESULTADO com 30 pessoas. Aqui voce vai ser as
-- duas pessoas, e controlar a ordem exata de cada passo com as maos.
-- Sem funcoes: SQL puro, para enxergar cada linha acontecendo.
--
-- Resete os dados:
--   docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql
--
-- Abra DOIS terminais lado a lado, [A] e [B]:
--   docker exec -it pg-race psql -U postgres -d shows
--
-- Copie e cole UM passo de cada vez, no terminal indicado.
-- Se algo der errado: ROLLBACK; nos dois e rode o setup de novo.
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: LOST UPDATE (o bug da versao 1)
-- ---------------------------------------------------------------------

-- [A] passo 1: Ana abre a pagina e ve quantos ingressos restam
BEGIN;
SELECT disponiveis FROM eventos WHERE id = 1;
-- 10. A aplicacao guarda "10" numa variavel.

-- [B] passo 2: Bruno faz a mesma coisa, no mesmo segundo
BEGIN;
SELECT disponiveis FROM eventos WHERE id = 1;
-- 10 tambem. A aplicacao do Bruno tambem guarda "10".

-- [A] passo 3: a aplicacao da Ana calcula 10 - 1 = 9 e grava
UPDATE eventos SET disponiveis = 9 WHERE id = 1;
INSERT INTO vendas (evento_id, comprador) VALUES (1, 'ana');
COMMIT;

-- [B] passo 4: a aplicacao do Bruno TAMBEM calcula 10 - 1 = 9 e grava
UPDATE eventos SET disponiveis = 9 WHERE id = 1;
INSERT INTO vendas (evento_id, comprador) VALUES (1, 'bruno');
COMMIT;

-- [A] passo 5: o estrago
SELECT disponiveis FROM eventos WHERE id = 1;
SELECT count(*) FROM vendas;
-- 2 vendas, mas o estoque so baixou 1. Um ingresso "sumiu" da conta.
-- O banco nao fez nada de errado: ele gravou EXATAMENTE o que mandaram.
-- O erro foi calcular o novo valor fora do banco, com um dado velho.


-- ---------------------------------------------------------------------
-- CENARIO 2: SELECT ... FOR UPDATE (a correcao pessimista)
-- ---------------------------------------------------------------------
-- Resete:  docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql

-- [A] passo 6: Ana le COM a intencao de alterar
BEGIN;
SELECT disponiveis FROM eventos WHERE id = 1 FOR UPDATE;
-- 10. E agora a linha esta TRAVADA para a Ana.

-- [B] passo 7: Bruno tenta ler do mesmo jeito
BEGIN;
SELECT disponiveis FROM eventos WHERE id = 1 FOR UPDATE;
-- O terminal [B] TRAVOU. Nao volta nada. Ele esta esperando a Ana.
-- (Um SELECT normal, sem FOR UPDATE, NAO travaria. Ele leria 10.
--  FOR UPDATE so funciona se TODO MUNDO que vai alterar usar FOR UPDATE.)

-- [A] passo 8: Ana grava e libera
UPDATE eventos SET disponiveis = 9 WHERE id = 1;
INSERT INTO vendas (evento_id, comprador) VALUES (1, 'ana');
COMMIT;
-- Olhe o terminal [B]: ele destravou e mostrou 9, o valor NOVO.

-- [B] passo 9: Bruno calcula com o valor certo
UPDATE eventos SET disponiveis = 8 WHERE id = 1;
INSERT INTO vendas (evento_id, comprador) VALUES (1, 'bruno');
COMMIT;

-- [A] passo 10:
SELECT disponiveis FROM eventos WHERE id = 1;
SELECT count(*) FROM vendas;
-- 8 disponiveis, 2 vendas. 8 + 2 = 10. A conta fecha.


-- ---------------------------------------------------------------------
-- CENARIO 3: UPDATE com a regra no WHERE (a correcao atomica)
-- ---------------------------------------------------------------------
-- Vamos ver o que acontece quando so resta 1 ingresso e dois tentam.
-- Resete e deixe so 1 ingresso:
--   docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql
--   docker exec pg-race psql -U postgres -d shows -c "UPDATE eventos SET disponiveis = 1"

-- [A] passo 11:
BEGIN;
UPDATE eventos SET disponiveis = disponiveis - 1 WHERE id = 1 AND disponiveis > 0;
-- UPDATE 1  -> a Ana pegou o ultimo. Ainda sem COMMIT.

-- [B] passo 12:
BEGIN;
UPDATE eventos SET disponiveis = disponiveis - 1 WHERE id = 1 AND disponiveis > 0;
-- TRAVOU, esperando a Ana (o UPDATE trava a linha sozinho, sem FOR UPDATE).

-- [A] passo 13:
COMMIT;
-- Olhe o [B]: destravou com "UPDATE 0".
-- O Postgres releu a linha depois do COMMIT da Ana, viu disponiveis = 0,
-- reavaliou o WHERE "disponiveis > 0", que agora e falso, e nao alterou
-- nada. A aplicacao do Bruno ve "0 linhas afetadas" e responde "esgotado".

-- [B] passo 14:
COMMIT;
SELECT disponiveis FROM eventos WHERE id = 1;
-- 0. Nunca negativo.


-- ---------------------------------------------------------------------
-- CENARIO 4: SERIALIZABLE (o banco percebe a corrida e aborta)
-- ---------------------------------------------------------------------
-- Mesmo codigo "ingenuo" do cenario 1, so mudando o isolamento.
-- Resete:  docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql

-- [A] passo 15:
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT disponiveis FROM eventos WHERE id = 1;
-- 10

-- [B] passo 16:
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT disponiveis FROM eventos WHERE id = 1;
-- 10

-- [A] passo 17:
UPDATE eventos SET disponiveis = 9 WHERE id = 1;
COMMIT;

-- [B] passo 18:
UPDATE eventos SET disponiveis = 9 WHERE id = 1;
-- ERROR: could not serialize access due to concurrent update
-- O Postgres sabe que o Bruno leu uma versao da linha que ja nao existe
-- mais. Em vez de deixar o lost update acontecer, ele aborta o Bruno.

-- [B] passo 19:
ROLLBACK;
-- Na aplicacao real, aqui entra o RETRY: comecar a transacao do zero.
-- Na 2a tentativa o Bruno vai ler 9, gravar 8, e tudo fecha.
