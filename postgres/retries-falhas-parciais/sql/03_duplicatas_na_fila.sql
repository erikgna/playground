-- =====================================================================
-- 03_duplicatas_na_fila.sql  -  A mesma mensagem chegando 2 vezes
-- =====================================================================
--
-- Filas como RabbitMQ e SQS entregam "pelo menos uma vez"
-- (at-least-once). Ou seja: as vezes entregam DUAS. Como?
--
--   Fila                         Consumidor
--    |  entrega msg-1  ------->   |  manda email, soma pontos, COMMIT
--    |                            |  vai mandar o "ack" (recebi!)...
--    |                            X  ...e cai antes. O ack nao chegou.
--    |  "nao recebi ack,          |
--    |   vou entregar de novo"    |
--    |  entrega msg-1  ------->   |  manda email DE NOVO, soma pontos DE NOVO
--
-- A fila nao tem como saber se o consumidor processou. Para ela, sem
-- ack = nao processou. Entao o CONSUMIDOR precisa aguentar duplicatas.
--
-- (Existe "exactly-once"? Na entrega, nao. O que existe e "efeito
--  exactly-once": entrega at-least-once + consumidor idempotente.
--  E isso que esta licao constroi.)
--
-- Resete e abra DOIS terminais [A] e [B]:
--   docker exec pg-retries psql -U postgres -d loja -f /sql/01_setup.sql
--   docker exec -it pg-retries psql -U postgres -d loja
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: consumidor ingenuo
-- ---------------------------------------------------------------------

-- [A] passo 1: a fila entrega msg-1
SELECT processar_sem_dedup('msg-1', 1);
-- processada

-- [A] passo 2: a fila entrega msg-1 DE NOVO (o ack se perdeu)
SELECT processar_sem_dedup('msg-1', 1);
-- processada

-- [A] passo 3:
SELECT count(*) FROM emails;            -- 2   <- a Ana recebeu 2 emails
SELECT total FROM pontos;               -- 20  <- e ganhou pontos em dobro


-- ---------------------------------------------------------------------
-- CENARIO 2: consumidor com inbox (mensagens_processadas)
-- ---------------------------------------------------------------------
-- Toda mensagem precisa de um ID unico, criado por quem PUBLICA.
-- Esse ID viaja junto com a mensagem e se repete na reentrega.

-- [A] passo 4: msg-2 chega pela primeira vez
SELECT processar('msg-2', 1);
-- processada

-- [A] passo 5: msg-2 chega de novo
SELECT processar('msg-2', 1);
-- duplicada, ignorada
-- Nesse caso o consumidor deve mandar o ack mesmo assim! Senao a fila
-- reentrega para sempre. "Duplicada" e um sucesso, nao um erro.

-- [A] passo 6:
SELECT count(*) FROM emails;            -- 3   (2 do cenario 1 + 1 agora)
SELECT total FROM pontos;               -- 30  (20 + 10)
SELECT * FROM mensagens_processadas;    -- msg-2


-- ---------------------------------------------------------------------
-- CENARIO 3: duas copias da mesma mensagem AO MESMO TEMPO
-- ---------------------------------------------------------------------
-- Acontece quando ha varios consumidores e a fila reentrega para outro
-- enquanto o primeiro ainda esta trabalhando (ex.: visibility timeout
-- do SQS menor que o tempo de processamento).

-- [A] passo 7:
BEGIN;
SELECT processar('msg-3', 1);
-- processada  (mas SEM COMMIT: o consumidor A ainda esta trabalhando)

-- [B] passo 8:
SELECT processar('msg-3', 1);
-- TRAVOU. O indice da PRIMARY KEY sabe que A esta inserindo 'msg-3'
-- e faz B esperar A decidir.

-- [A] passo 9:
COMMIT;
-- [B] destravou: duplicada, ignorada

-- (Se em vez de COMMIT o A tivesse feito ROLLBACK, o B destravaria
--  e processaria a mensagem ele mesmo. Teste: repita com 'msg-4'
--  e ROLLBACK no passo 9.)


-- ---------------------------------------------------------------------
-- CENARIO 4: o erro classico, marcar e processar SEPARADOS
-- ---------------------------------------------------------------------
-- Muita gente faz assim:
--   await redis.set(`processada:${id}`, 1)   // marca
--   await enviarEmail()                      // efeito
-- Sao dois sistemas, duas "transacoes". Veja o que acontece se cair
-- entre uma e outra.

-- [A] passo 10: marca como processada (gravado na hora, autocommit)
INSERT INTO mensagens_processadas (mensagem_id) VALUES ('msg-5');

-- [A] passo 11: o efeito falha (o processo caiu, o SMTP deu timeout...)
SELECT 1 / 0;
-- ERROR: division by zero

-- [A] passo 12: a fila reentrega msg-5
SELECT processar('msg-5', 1);
-- duplicada, ignorada
-- A Ana NUNCA vai receber esse email. A mensagem foi PERDIDA.
--
-- Inverter a ordem (efeito primeiro, marca depois) troca "perdida" por
-- "duplicada". So a MESMA TRANSACAO elimina as duas.
-- E se o efeito for externo (mandar email de verdade)? Ai nao da para
-- por na transacao. As saidas sao:
--   - o servico externo aceitar uma chave de idempotencia (msg id)
--   - ou aceitar que, raramente, o efeito duplica (um email a mais
--     costuma ser tolerado; um pagamento a mais, nunca)


-- ---------------------------------------------------------------------
-- CENARIO 5: idempotencia "natural"
-- ---------------------------------------------------------------------
-- Nem todo efeito precisa de inbox. Alguns ja sao idempotentes pela
-- forma como sao escritos. Compare:

-- NAO idempotente: cada execucao soma mais 10
UPDATE pontos SET total = total + 10 WHERE conta_id = 1;

-- Idempotente: executar 1 ou 10 vezes deixa o mesmo valor
UPDATE pedidos SET status = 'pago' WHERE id = 1;

-- Idempotente E seguro para concorrencia: so a primeira muda algo
UPDATE pedidos SET status = 'cancelado' WHERE id = 1 AND status = 'pago';
-- UPDATE 1
UPDATE pedidos SET status = 'cancelado' WHERE id = 1 AND status = 'pago';
-- UPDATE 0
--
-- Dica de design: prefira mensagens que digam o ESTADO FINAL
-- ("pedido 1 agora esta pago") em vez de um INCREMENTO
-- ("some 10 pontos"). Estado final aguenta duplicata de graca.
