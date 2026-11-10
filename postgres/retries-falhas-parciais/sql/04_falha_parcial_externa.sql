-- =====================================================================
-- 04_falha_parcial_externa.sql - Um passo FORA do banco
-- =====================================================================
-- Na vida real, cobrar o cartao e chamar um servico externo.
--
-- Por que nao chamar dentro da transacao?
--   1. Nosso ROLLBACK nao desfaz a cobranca la.
--   2. A transacao ficaria aberta travando coisas enquanto a rede demora.
--
-- Entao vira passos separados:
--   T1  pedido: criado -> pagando            (banco)
--   G   cobra o cartao                       (externo)
--   T2  baixa estoque + pedido: pago         (banco)
--
-- O servidor pode cair entre qualquer um. As ferramentas:
--   - status mostra onde parou
--   - chave fixa no servico externo: repetir e seguro
--   - job de recuperacao: acha pedidos parados e termina
--   - estorno: quando nao da para seguir
--
-- Resete e abra [A] e [B]:
--   docker exec pg-retries psql -U postgres -d loja -f /sql/01_setup.sql
--   docker exec -it pg-retries psql -U postgres -d loja
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: cai DEPOIS de cobrar e ANTES de marcar pago
-- ---------------------------------------------------------------------

-- [A] passo 1 (T1): pega o pedido 1
UPDATE pedidos SET status = 'pagando', atualizado_em = now()
 WHERE id = 1 AND status = 'criado'
RETURNING id, status;
-- 1 | pagando
-- Um segundo clique receberia 0 linhas e pararia aqui.

-- [A] passo 2 (G): cobra com a chave 'pedido-1'
SELECT gateway_cobrar('pedido-1', 100);
-- "nova": true, cobrado

-- [A] passo 3: O SERVIDOR CAIU. O T2 nunca rodou.
-- (Feche o [A] com \q.)

-- [B] passo 4: como ficou
SELECT id, status, atualizado_em FROM pedidos WHERE id = 1;
-- pagando   <- parado no meio
SELECT * FROM gateway_cobrancas;
-- cobrado   <- o dinheiro saiu
SELECT quantidade FROM estoque WHERE produto = 'caneca';
-- 1         <- estoque nao baixou
--
-- Falha parcial, mas VISIVEL: "pagando" diz "comecei e nao terminei".


-- ---------------------------------------------------------------------
-- CENARIO 2: o job de recuperacao termina o trabalho
-- ---------------------------------------------------------------------
-- Um job procura pedidos parados em "pagando" ha muito tempo.
-- Aqui: 10 segundos. Espere 10s depois do passo 2.

-- [B] passo 5: quem esta parado?
SELECT id, now() - atualizado_em AS parado_ha
  FROM pedidos
 WHERE status = 'pagando' AND atualizado_em < now() - interval '10 seconds';
-- Por que esperar? Um pedido parado ha 1 segundo pode estar
-- sendo processado agora. So mexa no que foi abandonado.

-- [B] passo 6: o job nao sabe se cobrou. Cobra de novo, MESMA chave:
SELECT gateway_cobrar('pedido-1', 100);
-- "nova": false -> reconheceu a chave. NAO cobrou de novo.
-- Por isso a chave e fixa ('pedido-1'), e nao sorteada a cada vez.

-- [B] passo 7 (T2): termina
BEGIN;
UPDATE pedidos SET status = 'pago', atualizado_em = now()
 WHERE id = 1 AND status = 'pagando';
-- UPDATE 1
UPDATE estoque SET quantidade = quantidade - 1 WHERE produto = 'caneca';
COMMIT;

-- [B] passo 8:
SELECT status FROM pedidos WHERE id = 1;                  -- pago
SELECT count(*) FROM gateway_cobrancas;                   -- 1 cobranca so
SELECT quantidade FROM estoque WHERE produto = 'caneca';  -- 0
--
-- O sistema se consertou sozinho.


-- ---------------------------------------------------------------------
-- CENARIO 3: dois jobs ao mesmo tempo
-- ---------------------------------------------------------------------
-- Com varios servidores, dois jobs podem achar o mesmo pedido.
-- Prepare um pedido parado de novo:

-- [B] passo 9:
UPDATE pedidos SET status = 'pagando', atualizado_em = now() - interval '1 minute'
 WHERE id = 1;
UPDATE estoque SET quantidade = 1 WHERE produto = 'caneca';

-- [A] passo 10: reconecte o [A] e comece o T2
BEGIN;
UPDATE pedidos SET status = 'pago', atualizado_em = now()
 WHERE id = 1 AND status = 'pagando';
-- UPDATE 1

-- [B] passo 11: o outro job tenta o mesmo
BEGIN;
UPDATE pedidos SET status = 'pago', atualizado_em = now()
 WHERE id = 1 AND status = 'pagando';
-- TRAVOU

-- [A] passo 12:
UPDATE estoque SET quantidade = quantidade - 1 WHERE produto = 'caneca';
COMMIT;

-- [B] destravou com UPDATE 0: "outro job ja fez". Entao:

-- [B] passo 13:
ROLLBACK;

SELECT quantidade FROM estoque WHERE produto = 'caneca';  -- 0, baixou 1 vez so


-- ---------------------------------------------------------------------
-- CENARIO 4: nao da para seguir -> DESFAZER (estorno)
-- ---------------------------------------------------------------------
-- Pedido 2: camiseta, estoque ZERO. Cobra, mas o T2 falha.
-- Repetir nao adianta. O dinheiro ja saiu.
-- Solucao: uma acao que desfaz a anterior (estorno).
-- Essa e a ideia do padrao SAGA.

-- [A] passo 14 (T1):
UPDATE pedidos SET status = 'pagando', atualizado_em = now()
 WHERE id = 2 AND status = 'criado';

-- [A] passo 15 (G):
SELECT gateway_cobrar('pedido-2', 100);
-- cobrou

-- [A] passo 16 (T2): falha
BEGIN;
UPDATE pedidos SET status = 'pago', atualizado_em = now()
 WHERE id = 2 AND status = 'pagando';
UPDATE estoque SET quantidade = quantidade - 1 WHERE produto = 'camiseta';
-- ERROR
ROLLBACK;
-- O pedido continua "pagando".

-- [A] passo 17: estorna
SELECT gateway_estornar('pedido-2');
-- estornado

-- [A] passo 18: marca o final
UPDATE pedidos SET status = 'cancelado', atualizado_em = now()
 WHERE id = 2 AND status = 'pagando';

-- [A] passo 19:
SELECT id, status FROM pedidos ORDER BY id;
-- 1 | pago
-- 2 | cancelado
SELECT chave, status FROM gateway_cobrancas ORDER BY chave;
-- pedido-1 | cobrado
-- pedido-2 | estornado
--
-- A ORDEM importa: estorna PRIMEIRO, marca cancelado DEPOIS.
-- Se cair no meio, o pedido fica "pagando" e o job tenta de novo.
-- Ao contrario: marcaria cancelado, cairia, e ninguem estornaria.
--
-- Regra: grave o estado final SO DEPOIS que tudo aconteceu.
