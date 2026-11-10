-- =====================================================================
-- 03_range_and_order.sql - Faixas e ORDER BY
-- =====================================================================
-- O indice ja esta em ordem. Entao ele serve para:
--   * faixas: BETWEEN, <, >
--   * ORDER BY: os dados ja vem ordenados
-- =====================================================================

\timing on

-- ---------------------------------------------------------------------
-- "Os 10 pedidos mais recentes"
-- ---------------------------------------------------------------------

-- SEM indice:
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, valor, criado_em
FROM pedidos
ORDER BY criado_em DESC
LIMIT 10;
-- Esperado: Seq Scan + Sort. ~85 ms.
-- Leu 2 milhoes, ordenou, devolveu 10.

CREATE INDEX idx_pedidos_criado_em ON pedidos (criado_em);

-- COM indice:
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, valor, criado_em
FROM pedidos
ORDER BY criado_em DESC
LIMIT 10;
-- Esperado: Index Scan Backward. ~0.05 ms. Sem Sort!
-- Foi ao fim do indice (datas mais novas) e pegou 10 andando para tras.


-- ---------------------------------------------------------------------
-- Faixa de datas
-- ---------------------------------------------------------------------

-- Faixa PEQUENA (1 dia): usa o indice.
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM pedidos
WHERE criado_em >= now() - interval '1 day';

-- Faixa ENORME (1 ano = metade da tabela): IGNORA o indice.
EXPLAIN (ANALYZE, BUFFERS)
SELECT sum(valor) FROM pedidos
WHERE criado_em >= now() - interval '365 days';

-- Por que?
-- Pelo indice, ele pula de pagina em pagina na tabela.
-- Para poucas linhas e otimo. Para metade da tabela, ler tudo
-- em sequencia sai mais barato.
-- Regra: indice ajuda quando a busca traz uma parte PEQUENA da tabela.


-- ---------------------------------------------------------------------
-- Teste: forcar o uso do indice
-- ---------------------------------------------------------------------
-- So para estudo. Nunca em producao.
SET enable_seqscan = off;

EXPLAIN (ANALYZE, BUFFERS)
SELECT sum(valor) FROM pedidos
WHERE criado_em >= now() - interval '365 days';

RESET enable_seqscan;

-- Ficou mais lento? Entao o planejador estava certo em ignorar o indice.
