-- =====================================================================
-- 02_seq_scan_vs_index.sql - A mesma busca, sem e com indice
-- =====================================================================
-- Pergunta: "quais sao os pedidos do cliente 4242?"
-- =====================================================================

-- Mostra quanto tempo cada comando levou.
\timing on

-- ---------------------------------------------------------------------
-- PASSO 1: EXPLAIN (so mostra o plano, nao roda a busca)
-- ---------------------------------------------------------------------
EXPLAIN
SELECT * FROM pedidos WHERE cliente_id = 4242;

-- Esperado:
--   Gather
--     ->  Parallel Seq Scan on pedidos
--           Filter: (cliente_id = 4242)
--
--   Seq Scan = le a tabela inteira.
--   Parallel = dividiu o trabalho entre varios processos.
--   Filter   = testa cada linha e joga fora as que nao servem.
--   cost     = numero inventado, so para comparar planos.
--   rows     = quantas linhas ele ACHA que vai achar.


-- ---------------------------------------------------------------------
-- PASSO 2: EXPLAIN ANALYZE (roda de verdade e mede)
-- ---------------------------------------------------------------------
-- BUFFERS mostra quantas paginas foram lidas.
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos WHERE cliente_id = 4242;

-- Esperado:
--   Parallel Seq Scan ... (actual ... rows=7 loops=3)
--     Rows Removed by Filter: 666660
--   Execution Time: ~40 ms
--
--   actual time = tempo real em ms.
--   rows x loops = total de linhas (3 processos x ~7).
--   Rows Removed by Filter = linhas lidas e jogadas fora.
--     Leu 2 milhoes para usar 20. Sinal claro de que falta indice.


-- ---------------------------------------------------------------------
-- PASSO 3: cria o indice
-- ---------------------------------------------------------------------
-- O indice guarda os cliente_id em ordem, cada um com o endereco
-- da linha na tabela. Como o indice do fim de um livro.
CREATE INDEX idx_pedidos_cliente ON pedidos (cliente_id);

-- O indice ocupa espaco proprio:
SELECT pg_size_pretty(pg_relation_size('idx_pedidos_cliente')) AS tamanho_indice;

-- Quantos niveis a arvore tem:
CREATE EXTENSION IF NOT EXISTS pageinspect;
SELECT level + 1 AS niveis_da_arvore FROM bt_metap('idx_pedidos_cliente');
-- Normalmente 3. Ou seja: 3 leituras para achar qualquer cliente.


-- ---------------------------------------------------------------------
-- PASSO 4: a mesma busca, agora com indice
-- ---------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos WHERE cliente_id = 4242;

-- Esperado:
--   Bitmap Heap Scan on pedidos (actual ... rows=20)
--     ->  Bitmap Index Scan on idx_pedidos_cliente
--           Index Cond: (cliente_id = 4242)
--   Execution Time: ~0.1 ms
--
--   Index Cond = filtrou dentro do indice. Nada lido a toa.
--   Bitmap = anota quais paginas tem o que queremos e le so elas.
--
-- Antes ~40 ms, agora ~0.13 ms. Uns 300x mais rapido.


-- ---------------------------------------------------------------------
-- PASSO 5: busca por id (1 linha so)
-- ---------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos WHERE id = 123456;

-- Esperado:
--   Index Scan using pedidos_pkey
--     Buffers: shared hit=4
--
-- 4 paginas = 3 do indice + 1 da tabela.
--
-- Na 1a vez pode aparecer "read" (veio do disco). Rode de novo e
-- vira "hit" (veio da memoria). Sempre rode 2-3 vezes antes de medir.
