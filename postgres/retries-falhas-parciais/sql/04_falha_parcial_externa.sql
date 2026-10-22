-- =====================================================================
-- 04_falha_parcial_externa.sql  -  Quando um passo esta FORA do banco
-- =====================================================================
--
-- Na licao 02 a transacao resolveu tudo. Mas o checkout real cobra o
-- cartao num GATEWAY (Stripe, Adyen), que e outro sistema, pela rede.
--
-- Por que nao chamar o gateway DENTRO da transacao?
--   1. O nosso ROLLBACK nao desfaz a cobranca no gateway.
--   2. A transacao ficaria aberta segurando locks enquanto a rede
--      demora (as vezes segundos). Outras requisicoes fazem fila.
--
-- Entao o checkout vira passos SEPARADOS, cada um com seu COMMIT:
--
--   T1  pedido: criado -> pagando            (nosso banco, COMMIT)
--   G   gateway_cobrar(chave do pedido)      (sistema externo)
--   T2  baixa estoque + pedido: pagando -> pago   (nosso banco, COMMIT)
--
-- E o processo pode cair entre QUALQUER um deles. As ferramentas:
--   - maquina de estados: o status diz onde o pedido parou
--   - chave de idempotencia no gateway: repetir G e seguro
--   - job de recuperacao: acha pedidos parados e termina o trabalho
--   - compensacao: se nao da para seguir em frente, desfaz o que foi feito
--
-- Resete e abra DOIS terminais [A] e [B]:
--   docker exec pg-retries psql -U postgres -d loja -f /sql/01_setup.sql
--   docker exec -it pg-retries psql -U postgres -d loja
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: o servidor cai DEPOIS de cobrar e ANTES de marcar pago
-- ---------------------------------------------------------------------

-- [A] passo 1 (T1): reivindica o pedido 1
UPDATE pedidos SET status = 'pagando', atualizado_em = now()
 WHERE id = 1 AND status = 'criado'
RETURNING id, status;
-- 1 | pagando
-- O "AND status = 'criado'" garante que so UM processo comeca o
-- checkout. Um segundo clique receberia 0 linhas e pararia aqui.

-- [A] passo 2 (G): chama o gateway com a chave 'pedido-1'
SELECT gateway_cobrar('pedido-1', 100);
-- {"nova": true, "chave": "pedido-1", "valor": 100.00, "status": "cobrado"}

-- [A] passo 3: O SERVIDOR CAIU AQUI. O T2 nunca rodou.
-- (Feche o terminal [A] com \q para sentir o drama.)

-- [B] passo 4: o estado do mundo
SELECT id, status, atualizado_em FROM pedidos WHERE id = 1;
-- 1 | pagando           <- parado no meio
SELECT * FROM gateway_cobrancas;
-- pedido-1 | 100.00 | cobrado   <- o dinheiro saiu do cartao
SELECT quantidade FROM estoque WHERE produto = 'caneca';
-- 1                    <- a caneca nao foi reservada
--
-- Falha parcial. MAS, diferente da licao 02, agora ela e VISIVEL:
-- o status 'pagando' esta dizendo "comecei e nao terminei".
-- Sem esse estado intermediario, nao haveria como achar o problema.


-- ---------------------------------------------------------------------
-- CENARIO 2: o job de recuperacao termina o trabalho
-- ---------------------------------------------------------------------
-- Um job roda de tempos em tempos (ex.: a cada minuto) procurando
-- pedidos parados em 'pagando' ha mais tempo do que o normal.
-- Aqui usamos 10 segundos. Espere 10s depois do passo 2.

-- [B] passo 5: quem esta preso?
SELECT id, now() - atualizado_em AS parado_ha
  FROM pedidos
 WHERE status = 'pagando' AND atualizado_em < now() - interval '10 seconds';
-- 1 | 00:00:12.345   (depende de quanto voce esperou)
--
-- Por que esperar um tempo? Porque um pedido em 'pagando' ha 1 segundo
-- provavelmente ainda esta sendo processado por alguem vivo. O job so
-- deve mexer no que claramente foi abandonado.

-- [B] passo 6: o job NAO sabe se o gateway cobrou ou nao.
-- Ele simplesmente chama de novo, com A MESMA CHAVE:
SELECT gateway_cobrar('pedido-1', 100);
-- {"nova": false, "chave": "pedido-1", "valor": 100.00, "status": "cobrado"}
-- "nova": false -> o gateway reconheceu a chave e NAO cobrou de novo.
-- E exatamente por isso que a chave precisa ser derivada do pedido
-- ('pedido-' || id) e nao gerada aleatoriamente a cada tentativa.

-- [B] passo 7 (T2): termina o checkout
BEGIN;
UPDATE pedidos SET status = 'pago', atualizado_em = now()
 WHERE id = 1 AND status = 'pagando';
-- UPDATE 1
UPDATE estoque SET quantidade = quantidade - 1 WHERE produto = 'caneca';
COMMIT;

-- [B] passo 8:
SELECT status FROM pedidos WHERE id = 1;                  -- pago
SELECT count(*) FROM gateway_cobrancas;                   -- 1, cobrou uma vez so
SELECT quantidade FROM estoque WHERE produto = 'caneca';  -- 0
--
-- O sistema se curou sozinho. Ninguem precisou ser acordado.


-- ---------------------------------------------------------------------
-- CENARIO 3: dois jobs de recuperacao ao mesmo tempo
-- ---------------------------------------------------------------------
-- Em producao voce roda varias instancias. As duas podem achar o
-- mesmo pedido preso. Prepare um pedido preso de novo:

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
-- TRAVOU (A segura o lock da linha)

-- [A] passo 12:
UPDATE estoque SET quantidade = quantidade - 1 WHERE produto = 'caneca';
COMMIT;

-- [B]: destravou com UPDATE 0. Releu a linha, viu 'pago', nao bate
-- com 'pagando'. 0 linhas = "outro job ja fez". Entao:

-- [B] passo 13:
ROLLBACK;

SELECT quantidade FROM estoque WHERE produto = 'caneca';  -- 0, baixou uma vez so
--
-- (Alternativa usada em filas no Postgres: SELECT ... FOR UPDATE SKIP LOCKED.
--  Em vez de esperar, o segundo job PULA o pedido e pega outro.)


-- ---------------------------------------------------------------------
-- CENARIO 4: nao da para seguir em frente -> COMPENSAR
-- ---------------------------------------------------------------------
-- Pedido 2: camiseta, estoque ZERO. O gateway cobra, mas o T2 falha
-- porque nao ha produto. Nao adianta fazer retry: o erro e permanente.
-- O dinheiro ja saiu do cartao e o nosso ROLLBACK nao devolve.
-- A saida e uma COMPENSACAO: uma nova acao que desfaz o efeito da
-- anterior. E a ideia central do padrao SAGA.

-- [A] passo 14 (T1):
UPDATE pedidos SET status = 'pagando', atualizado_em = now()
 WHERE id = 2 AND status = 'criado';

-- [A] passo 15 (G):
SELECT gateway_cobrar('pedido-2', 100);
-- "nova": true, cobrou

-- [A] passo 16 (T2): falha
BEGIN;
UPDATE pedidos SET status = 'pago', atualizado_em = now()
 WHERE id = 2 AND status = 'pagando';
UPDATE estoque SET quantidade = quantidade - 1 WHERE produto = 'camiseta';
-- ERROR: ... violates check constraint
ROLLBACK;
-- O pedido voltou a 'pagando' (o ROLLBACK desfez o 'pago').

-- [A] passo 17: compensacao
SELECT gateway_estornar('pedido-2');
-- {"chave": "pedido-2", "status": "estornado"}

-- [A] passo 18: registra o final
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
-- Note a ORDEM: estorna PRIMEIRO, marca cancelado DEPOIS.
-- Se cair entre os dois, o pedido continua 'pagando' e o job de
-- recuperacao tenta de novo. Como gateway_estornar e idempotente,
-- estornar 2 vezes nao tem problema.
-- Se fosse ao contrario (cancelado primeiro, cair, estorno nunca roda),
-- o job nao acharia nada e a Ana ficaria sem o dinheiro.
--
-- Regra geral: GRAVE O ESTADO FINAL SO DEPOIS QUE O EFEITO ACONTECEU.
-- Enquanto o estado for intermediario, alguem ainda pode terminar o trabalho.
