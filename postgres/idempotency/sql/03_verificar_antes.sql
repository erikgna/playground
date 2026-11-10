-- =====================================================================
-- 03_verificar_antes.sql - "Olhar antes de inserir" nao basta
-- =====================================================================
-- Ideia: antes de cobrar, ver se ja existe pagamento com a chave.
--
--   if (await jaExiste(chave)) return
--   await cobrar()
--
-- Funciona com 1 por vez. Quebra com 2 juntos.
--
-- Resete:
--   docker exec pg-idempotency psql -U postgres -d loja -f /sql/01_setup.sql
--
-- Abra [A] e [B]:
--   docker exec -it pg-idempotency psql -U postgres -d loja
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: um por vez -> funciona
-- ---------------------------------------------------------------------

-- [A] passo 1:
SELECT cobrar_verificando_antes('pedido-1', 1, 100);

-- [A] passo 2: repete com a mesma chave
SELECT cobrar_verificando_antes('pedido-1', 1, 100);
-- Mesmo id. Nao cobrou de novo.

-- [A] passo 3:
SELECT saldo FROM contas WHERE id = 1;
-- 900. Certo... por enquanto.


-- ---------------------------------------------------------------------
-- CENARIO 2: dois juntos -> quebra
-- ---------------------------------------------------------------------
-- BEGIN deixa a transacao de [A] aberta, como se ainda estivesse rodando.

-- [A] passo 4:
BEGIN;
SELECT cobrar_verificando_antes('pedido-2', 1, 100);
-- Cobrou, mas SEM COMMIT. Os outros ainda nao veem.

-- [B] passo 5: a repeticao chega
SELECT cobrar_verificando_antes('pedido-2', 1, 100);
-- [B] olhou, nao achou (o de [A] nao foi confirmado) e seguiu.
-- Travou na hora de mexer na conta, porque [A] esta usando.

-- [A] passo 6:
COMMIT;
-- [B] destravou e cobrou tambem.

-- [A] passo 7:
SELECT id, valor, chave FROM pagamentos WHERE chave = 'pedido-2';
-- 2 linhas com a mesma chave.
SELECT saldo FROM contas WHERE id = 1;
-- 700. Cobrou 2 vezes.

-- ---------------------------------------------------------------------
-- A LICAO
-- ---------------------------------------------------------------------
-- Entre "olhar" e "agir" existe um intervalo. Outro pode passar por ele.
--
-- Acontece com: clique duplo, retry do app, servidor reenviando.
--
-- Precisamos que "olhar + agir" seja UM passo so.
-- No banco, isso e uma coluna UNIQUE.
