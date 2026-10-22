-- =====================================================================
-- 04_chave_unica.sql  -  A solucao: chave unica + resposta salva
-- =====================================================================
--
-- A funcao cobrar() (veja no 01_setup.sql) nao pergunta "existe?".
-- Ela TENTA INSERIR a chave na tabela chaves_idempotencia, cuja coluna
-- "chave" e PRIMARY KEY (portanto UNICA).
--
-- Inserir numa coluna unica e "verificar + agir" em UM passo atomico.
-- O proprio indice unico funciona como um porteiro: so deixa um passar.
--
-- Resete os dados:
--   docker exec pg-idempotency psql -U postgres -d loja -f /sql/01_setup.sql
--
-- Abra DOIS terminais [A] e [B]:
--   docker exec -it pg-idempotency psql -U postgres -d loja
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: retry simples
-- ---------------------------------------------------------------------

-- [A] passo 1:
SELECT cobrar('pedido-1', 1, 100);
-- {"status": 201, "pagamento_id": 1}

-- [A] passo 2: o retry
SELECT cobrar('pedido-1', 1, 100);
-- {"status": 201, "repetida": true, "pagamento_id": 1}
-- Mesma resposta, mesmo pagamento. Nada foi cobrado.
-- Para o app do cliente, e como se a primeira resposta tivesse chegado.

-- [A] passo 3:
SELECT saldo FROM contas WHERE id = 1;
-- 900
SELECT * FROM chaves_idempotencia;
-- A "memoria": chave, impressao digital dos dados e a resposta guardada.


-- ---------------------------------------------------------------------
-- CENARIO 2: duas requisicoes ao mesmo tempo
-- ---------------------------------------------------------------------

-- [A] passo 4:
BEGIN;
SELECT cobrar('pedido-2', 1, 100);
-- Inseriu a chave 'pedido-2' e cobrou, mas SEM COMMIT.

-- [B] passo 5:
SELECT cobrar('pedido-2', 1, 100);
-- TRAVOU. E aqui esta a diferenca para a licao 03:
-- [B] travou NO INSERT DA CHAVE, ANTES de decidir qualquer coisa.
-- O indice unico sabe que [A] esta inserindo 'pedido-2' e manda [B]
-- esperar para ver se [A] confirma ou desiste.

-- [A] passo 6:
COMMIT;
-- [B] destravou e respondeu:
-- {"status": 201, "repetida": true, "pagamento_id": 2}
-- Mesma resposta que [A]. Cobrou uma vez so.

-- [A] passo 7:
SELECT count(*) FROM pagamentos WHERE chave = 'pedido-2';
-- 1
SELECT saldo FROM contas WHERE id = 1;
-- 800 (100 do pedido-1 + 100 do pedido-2)


-- ---------------------------------------------------------------------
-- CENARIO 3: a primeira requisicao falha no meio
-- ---------------------------------------------------------------------
-- Se [A] der erro e fizer ROLLBACK, a chave dele tambem some.
-- Isso e bom: a operacao nao aconteceu, entao o retry deve tentar de novo.

-- [A] passo 8:
BEGIN;
SELECT cobrar('pedido-3', 1, 100);

-- [B] passo 9:
SELECT cobrar('pedido-3', 1, 100);
-- TRAVOU esperando [A].

-- [A] passo 10: simulando uma falha (servidor caiu, erro, etc)
ROLLBACK;
-- [B] destravou e respondeu {"status": 201, "pagamento_id": ...}
-- SEM "repetida". [B] virou a primeira requisicao de verdade.
-- Curiosidade: o pagamento_id de [B] "pulou" um numero. Sequences
-- (bigserial) nunca voltam atras no ROLLBACK. Buracos nos ids sao normais.

-- [A] passo 11:
SELECT count(*) FROM pagamentos WHERE chave = 'pedido-3';
-- 1. Nem zero, nem dois.


-- ---------------------------------------------------------------------
-- CENARIO 4: o cliente reusa a chave com dados diferentes
-- ---------------------------------------------------------------------

-- [A] passo 12:
SELECT cobrar('pedido-1', 1, 999);
-- {"status": 422, "erro": "chave ja usada com outros dados"}
--
-- Por que nao simplesmente devolver a resposta antiga?
-- Porque o cliente pediu R$ 999 e receberia "201 sucesso" de uma cobranca
-- de R$ 100. Ele acharia que pagou 999. Melhor falhar alto.
-- E por isso que guardamos o hash_requisicao.


-- ---------------------------------------------------------------------
-- CENARIO 5: respostas de erro tambem sao guardadas
-- ---------------------------------------------------------------------

-- [A] passo 13: a conta 2 tem 1000, pedimos 5000
SELECT cobrar('pedido-4', 2, 5000);
-- {"status": 402, "erro": "saldo insuficiente"}

-- [A] passo 14: o Bruno deposita dinheiro e o app faz retry com a MESMA chave
UPDATE contas SET saldo = 10000 WHERE id = 2;
SELECT cobrar('pedido-4', 2, 5000);
-- {"status": 402, ..., "repetida": true}
-- Continua 402! A chave "lembra" do resultado, inclusive do erro.
--
-- Isso e uma DECISAO de design, nao um bug. A Stripe faz assim.
-- A regra e: mesma chave = mesma resposta, sempre.
-- Se o cliente quer tentar de novo DE VERDADE, ele gera uma chave NOVA.
--
-- Mas atencao: isso vale para erros de NEGOCIO (saldo, validacao).
-- Erros de INFRA (banco caiu, timeout) fazem ROLLBACK, a chave some,
-- e o retry tenta de novo normalmente (cenario 3).


-- ---------------------------------------------------------------------
-- O QUE FAZ ISSO FUNCIONAR (resumo)
-- ---------------------------------------------------------------------
-- 1. A chave tem restricao UNIQUE no banco. Nao no codigo, NO BANCO.
-- 2. A chave e gravada na MESMA transacao que o efeito (debito + pagamento).
--    Ou tudo e gravado, ou nada e. Nunca fica "cobrou mas nao gravou a chave".
-- 3. A resposta e salva junto, para o retry receber exatamente a mesma.
-- 4. Um hash dos dados detecta chave reutilizada com outro conteudo.
