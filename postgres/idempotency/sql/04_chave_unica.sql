-- =====================================================================
-- 04_chave_unica.sql - A solucao: chave unica + resposta guardada
-- =====================================================================
-- cobrar() nao pergunta "existe?". Ela TENTA INSERIR a chave.
-- Como a chave e unica, o banco funciona como porteiro: so um passa.
--
-- Resete:
--   docker exec pg-idempotency psql -U postgres -d loja -f /sql/01_setup.sql
--
-- Abra [A] e [B]:
--   docker exec -it pg-idempotency psql -U postgres -d loja
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: repetir o pedido
-- ---------------------------------------------------------------------

-- [A] passo 1:
SELECT cobrar('pedido-1', 1, 100);
-- {"status": 201, "pagamento_id": 1}

-- [A] passo 2: repete
SELECT cobrar('pedido-1', 1, 100);
-- {"status": 201, "repetida": true, "pagamento_id": 1}
-- Mesma resposta. Nao cobrou de novo.

-- [A] passo 3:
SELECT saldo FROM contas WHERE id = 1;
-- 900
SELECT * FROM chaves_idempotencia;
-- A "memoria": chave, impressao digital e resposta.


-- ---------------------------------------------------------------------
-- CENARIO 2: dois ao mesmo tempo
-- ---------------------------------------------------------------------

-- [A] passo 4:
BEGIN;
SELECT cobrar('pedido-2', 1, 100);
-- Inseriu a chave e cobrou, SEM COMMIT.

-- [B] passo 5:
SELECT cobrar('pedido-2', 1, 100);
-- TRAVOU logo ao inserir a chave, ANTES de decidir qualquer coisa.
-- Essa e a diferenca para a licao 03.

-- [A] passo 6:
COMMIT;
-- [B] destravou e respondeu com "repetida": true.
-- Cobrou uma vez so.

-- [A] passo 7:
SELECT count(*) FROM pagamentos WHERE chave = 'pedido-2';
-- 1
SELECT saldo FROM contas WHERE id = 1;
-- 800 (pedido-1 + pedido-2)


-- ---------------------------------------------------------------------
-- CENARIO 3: o primeiro falha no meio
-- ---------------------------------------------------------------------
-- Se [A] desistir (ROLLBACK), a chave some junto.
-- Bom: nada aconteceu, entao a repeticao pode tentar.

-- [A] passo 8:
BEGIN;
SELECT cobrar('pedido-3', 1, 100);

-- [B] passo 9:
SELECT cobrar('pedido-3', 1, 100);
-- TRAVOU esperando [A].

-- [A] passo 10: simula uma falha
ROLLBACK;
-- [B] destravou e virou o primeiro (sem "repetida").
-- O id pode "pular" um numero. Normal: ids nao voltam no ROLLBACK.

-- [A] passo 11:
SELECT count(*) FROM pagamentos WHERE chave = 'pedido-3';
-- 1. Nem zero, nem dois.


-- ---------------------------------------------------------------------
-- CENARIO 4: mesma chave, dados diferentes
-- ---------------------------------------------------------------------

-- [A] passo 12:
SELECT cobrar('pedido-1', 1, 999);
-- {"status": 422, "erro": "chave ja usada com outros dados"}
--
-- Se devolvesse a resposta antiga, o cliente acharia que pagou 999.
-- Melhor dar erro.


-- ---------------------------------------------------------------------
-- CENARIO 5: erros tambem sao guardados
-- ---------------------------------------------------------------------

-- [A] passo 13: conta 2 tem 1000, pedimos 5000
SELECT cobrar('pedido-4', 2, 5000);
-- {"status": 402, "erro": "saldo insuficiente"}

-- [A] passo 14: Bruno deposita e o app repete com a MESMA chave
UPDATE contas SET saldo = 10000 WHERE id = 2;
SELECT cobrar('pedido-4', 2, 5000);
-- Continua 402! Mesma chave = mesma resposta, sempre.
-- Quer tentar de verdade? Use uma chave NOVA.
--
-- Isso vale para erros de regra (saldo, validacao).
-- Se o banco cair, tudo e desfeito e a repeticao funciona (cenario 3).


-- ---------------------------------------------------------------------
-- RESUMO
-- ---------------------------------------------------------------------
-- 1. Chave UNIQUE no banco (nao no codigo).
-- 2. Chave e cobranca na mesma transacao.
-- 3. Resposta guardada junto da chave.
-- 4. Impressao digital dos dados para pegar chave reusada.
