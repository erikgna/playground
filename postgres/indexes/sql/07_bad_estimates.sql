-- =====================================================================
-- 07_bad_estimates.sql - Quando o planejador erra a conta
-- =====================================================================
-- O planejador decide com base em estimativas.
-- Estimativa errada = plano ruim.
--
-- Compare sempre "rows" (estimado) com "actual rows" (real).
-- =====================================================================

\timing on

-- Desliga a manutencao automatica para ela nao "consertar" sozinha.
ALTER TABLE pedidos SET (autovacuum_enabled = false);

-- 300 mil pedidos com um status novo: 'estornado'.
-- As estatisticas ainda nao sabem que ele existe.
INSERT INTO pedidos (cliente_id, status, email, valor, criado_em)
SELECT (random() * 100000)::int + 1, 'estornado', 'x@x.com', 1, now()
FROM generate_series(1, 300000);

CREATE INDEX idx_pedidos_status ON pedidos (status);

-- Estatisticas velhas:
EXPLAIN (ANALYZE)
SELECT * FROM pedidos WHERE status = 'estornado';
-- Resultado:
--   Index Scan ... (rows=1) (actual ... rows=300000)
--
-- Achou que vinha 1 linha. Vieram 300 mil.
-- Escolheu o plano certo para 1 linha, nao para 300 mil.

-- Atualiza as estatisticas.
ANALYZE pedidos;

EXPLAIN (ANALYZE)
SELECT * FROM pedidos WHERE status = 'estornado';
-- Resultado:
--   Bitmap Heap Scan (rows=297083) (actual ... rows=300000)
--
-- Estimativa certa, plano certo.
--
-- Licao: depois de inserir muitos dados, rode ANALYZE.

-- Desfaz o experimento.
DELETE FROM pedidos WHERE status = 'estornado';
DROP INDEX idx_pedidos_status;
ALTER TABLE pedidos RESET (autovacuum_enabled);
VACUUM ANALYZE pedidos;


-- ---------------------------------------------------------------------
-- BONUS: indices que ninguem usa
-- ---------------------------------------------------------------------
-- Eles so ocupam espaco e deixam a escrita mais lenta.
-- vezes_usado = 0 -> candidato a ser apagado.
SELECT
    indexrelname                                   AS indice,
    idx_scan                                       AS vezes_usado,
    pg_size_pretty(pg_relation_size(indexrelid))   AS tamanho
FROM pg_stat_user_indexes
WHERE relname = 'pedidos'
ORDER BY idx_scan;
