-- =====================================================================
-- 06_index_only_scan.sql - Responder so com o indice
-- =====================================================================
-- Normalmente sao 2 passos:
--   1. acha a linha no indice
--   2. vai na tabela buscar o resto  <- caro
--
-- Se o indice ja tem TODAS as colunas pedidas, pula o passo 2.
-- Isso e o "Index Only Scan".
-- =====================================================================

\timing on

-- Indice da licao 04.
CREATE INDEX IF NOT EXISTS idx_pedidos_cliente_data ON pedidos (cliente_id, criado_em);

-- Pede "valor", que NAO esta no indice -> vai na tabela.
EXPLAIN (ANALYZE, BUFFERS)
SELECT cliente_id, criado_em, valor
FROM pedidos WHERE cliente_id BETWEEN 1000 AND 1100;
-- Esperado: Bitmap Heap Scan.

-- ---------------------------------------------------------------------
-- INCLUDE: coloca uma coluna extra dentro do indice
-- ---------------------------------------------------------------------
CREATE INDEX idx_pedidos_cliente_data_cover
    ON pedidos (cliente_id, criado_em) INCLUDE (valor);

EXPLAIN (ANALYZE, BUFFERS)
SELECT cliente_id, criado_em, valor
FROM pedidos WHERE cliente_id BETWEEN 1000 AND 1100;
-- Surpresa: provavelmente AINDA nao usou o indice novo. Por que?


-- ---------------------------------------------------------------------
-- O papel do VACUUM
-- ---------------------------------------------------------------------
-- O indice nao sabe se a linha esta "valendo" para voce.
-- O Postgres anota isso num mapa: "nesta pagina, tudo esta valendo".
--
-- Pagina anotada     -> confia no indice, nao vai na tabela.
-- Pagina nao anotada -> precisa ir na tabela conferir.
--
-- Tabela nova = nenhuma pagina anotada.
-- Quem faz essa anotacao e o VACUUM.
VACUUM pedidos;

EXPLAIN (ANALYZE, BUFFERS)
SELECT cliente_id, criado_em, valor
FROM pedidos WHERE cliente_id BETWEEN 1000 AND 1100;
-- Esperado:
--   Index Only Scan using idx_pedidos_cliente_data_cover
--     Heap Fetches: 0     <- nenhuma ida a tabela
--     Buffers: ~14        <- antes eram ~1960 paginas
--
-- Em producao, o autovacuum faz isso sozinho.

DROP INDEX idx_pedidos_cliente_data_cover;
