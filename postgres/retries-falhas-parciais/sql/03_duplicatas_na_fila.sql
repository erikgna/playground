-- =====================================================================
-- 03_duplicatas_na_fila.sql - A mesma mensagem chegando 2 vezes
-- =====================================================================
-- Filas (RabbitMQ, SQS) entregam "pelo menos uma vez". As vezes, duas:
--
--   Fila                    Consumidor
--    | entrega msg-1  --->   | faz o trabalho
--    |                       X cai antes de dizer "recebi"
--    | "nao confirmou,       |
--    |  entrego de novo"     |
--    | entrega msg-1  --->   | faz o trabalho DE NOVO
--
-- Entao quem consome precisa aguentar mensagens repetidas.
--
-- Resete e abra [A] e [B]:
--   docker exec pg-retries psql -U postgres -d loja -f /sql/01_setup.sql
--   docker exec -it pg-retries psql -U postgres -d loja
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: sem protecao
-- ---------------------------------------------------------------------

-- [A] passo 1: chega msg-1
SELECT processar_sem_dedup('msg-1', 1);

-- [A] passo 2: chega msg-1 de novo
SELECT processar_sem_dedup('msg-1', 1);

-- [A] passo 3:
SELECT count(*) FROM emails;            -- 2  <- 2 emails
SELECT total FROM pontos;               -- 20 <- pontos em dobro


-- ---------------------------------------------------------------------
-- CENARIO 2: com inbox
-- ---------------------------------------------------------------------
-- Toda mensagem tem um id unico, que se repete na reentrega.

-- [A] passo 4: msg-2 chega
SELECT processar('msg-2', 1);
-- processada

-- [A] passo 5: msg-2 chega de novo
SELECT processar('msg-2', 1);
-- duplicada, ignorada
-- O consumidor deve confirmar mesmo assim. Duplicata e sucesso.

-- [A] passo 6:
SELECT count(*) FROM emails;            -- 3  (2 + 1)
SELECT total FROM pontos;               -- 30 (20 + 10)
SELECT * FROM mensagens_processadas;    -- msg-2


-- ---------------------------------------------------------------------
-- CENARIO 3: duas copias AO MESMO TEMPO
-- ---------------------------------------------------------------------
-- Acontece quando ha varios consumidores.

-- [A] passo 7:
BEGIN;
SELECT processar('msg-3', 1);
-- processada, SEM COMMIT

-- [B] passo 8:
SELECT processar('msg-3', 1);
-- TRAVOU, esperando [A].

-- [A] passo 9:
COMMIT;
-- [B] destravou: duplicada, ignorada

-- (Se [A] fizesse ROLLBACK, [B] faria o trabalho.
--  Teste com 'msg-4' e ROLLBACK no passo 9.)


-- ---------------------------------------------------------------------
-- CENARIO 4: o erro classico - marcar e fazer SEPARADOS
-- ---------------------------------------------------------------------
-- Muita gente faz:
--   await redis.set(`processada:${id}`, 1)   // marca
--   await enviarEmail()                      // faz
-- E se cair no meio?

-- [A] passo 10: marca (gravado na hora)
INSERT INTO mensagens_processadas (mensagem_id) VALUES ('msg-5');

-- [A] passo 11: o trabalho falha
SELECT 1 / 0;
-- ERROR

-- [A] passo 12: a fila entrega msg-5 de novo
SELECT processar('msg-5', 1);
-- duplicada, ignorada
-- A Ana NUNCA recebe esse email. Mensagem perdida.
--
-- Inverter (fazer, depois marcar) troca "perdida" por "duplicada".
-- So a MESMA TRANSACAO resolve os dois.


-- ---------------------------------------------------------------------
-- CENARIO 5: idempotencia "natural"
-- ---------------------------------------------------------------------
-- Alguns comandos ja aguentam repeticao pelo jeito que sao escritos.

-- NAO: cada vez soma mais 10
UPDATE pontos SET total = total + 10 WHERE conta_id = 1;

-- SIM: 1 ou 10 vezes, mesmo resultado
UPDATE pedidos SET status = 'pago' WHERE id = 1;

-- SIM, e so o primeiro muda algo:
UPDATE pedidos SET status = 'cancelado' WHERE id = 1 AND status = 'pago';
-- UPDATE 1
UPDATE pedidos SET status = 'cancelado' WHERE id = 1 AND status = 'pago';
-- UPDATE 0
--
-- Dica: prefira mensagens com o estado final ("pedido 1 esta pago")
-- em vez de somas ("some 10 pontos").
