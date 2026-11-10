-- =====================================================================
-- 04_composite_index.sql - Indice com 2 colunas
-- =====================================================================
-- Pense numa lista telefonica, ordenada por (sobrenome, nome):
--   * "Silva, Ana"    -> facil
--   * todos os Silva  -> facil (1a coluna)
--   * todas as Ana    -> dificil: estao espalhadas pela lista toda
--
-- Ou seja: a ORDEM das colunas importa.
-- =====================================================================

\timing on

-- Remove indices das licoes anteriores.
DROP INDEX IF EXISTS idx_pedidos_cliente;
DROP INDEX IF EXISTS idx_pedidos_criado_em;

-- Tela "Meus Pedidos": pedidos de um cliente, do mais novo ao mais velho.
CREATE INDEX idx_pedidos_cliente_data ON pedidos (cliente_id, criado_em);

-- Dentro do indice fica assim:
--   (4241, 2025-01-03)
--   (4242, 2024-11-20)   <- pedidos do 4242 juntos
--   (4242, 2025-02-14)      e ja em ordem de data
--   (4243, 2024-12-25)

-- ---------------------------------------------------------------------
-- CASO 1: filtra pela 1a coluna, ordena pela 2a -> otimo
-- ---------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos
WHERE cliente_id = 4242
ORDER BY criado_em DESC
LIMIT 5;
-- Esperado: Index Scan Backward. Sem Sort.

-- ---------------------------------------------------------------------
-- CASO 2: filtra pelas 2 colunas -> otimo
-- ---------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos
WHERE cliente_id = 4242
  AND criado_em >= now() - interval '180 days';
-- Esperado: Index Cond com as 2 condicoes.

-- ---------------------------------------------------------------------
-- CASO 3: filtra so pela 2a coluna -> indice nao ajuda
-- ---------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos
WHERE criado_em >= now() - interval '1 hour';
-- Esperado: Seq Scan. E o caso "procurar todas as Ana".

-- ---------------------------------------------------------------------
-- Regra para a ordem das colunas
-- ---------------------------------------------------------------------
--   1. Colunas com "=" primeiro.
--   2. Colunas de faixa ou ORDER BY depois.
--   3. Indice (A, B) ja serve para buscas so por A.
--      Nao precisa criar (A) separado.
--
-- Todo indice deixa INSERT/UPDATE/DELETE mais lentos.
