-- =====================================================================
-- 07_bad_estimates.sql  -  Quando o planejador erra a conta
-- =====================================================================
--
-- O planejador escolhe o plano com base em ESTIMATIVAS (rows=...).
-- Se a estimativa estiver muito longe da realidade (actual rows=...),
-- ele pode escolher um plano ruim.
--
-- A habilidade mais importante ao ler EXPLAIN ANALYZE:
--   comparar  "rows" estimado  vs  "actual rows".
-- Diferenca de 10x ou mais = investigar.
-- =====================================================================

\timing on

-- Desliga o autovacuum desta tabela para o experimento ser previsivel.
-- (autovacuum tambem roda ANALYZE automatico e "consertaria" sozinho)
ALTER TABLE pedidos SET (autovacuum_enabled = false);

-- Inserimos 300 mil pedidos 'estornado', um status que NAO existia
-- quando as estatisticas foram coletadas.
INSERT INTO pedidos (cliente_id, status, email, valor, criado_em)
SELECT (random() * 100000)::int + 1, 'estornado', 'x@x.com', 1, now()
FROM generate_series(1, 300000);

CREATE INDEX idx_pedidos_status ON pedidos (status);

-- Estatisticas velhas: o planejador acha que quase nao existe 'estornado'.
EXPLAIN (ANALYZE)
SELECT * FROM pedidos WHERE status = 'estornado';
-- Saida obtida:
--   Index Scan using idx_pedidos_status (cost=0.43..8.45 rows=1) (actual ... rows=300000)
--
-- Estimou 1 linha, vieram 300 mil. Erro de 300.000x.
-- Escolheu Index Scan (otimo para 1 linha) para buscar 300 mil linhas,
-- uma por uma. Plano escolhido com base numa mentira.

-- Atualiza as estatisticas.
ANALYZE pedidos;

EXPLAIN (ANALYZE)
SELECT * FROM pedidos WHERE status = 'estornado';
-- Saida obtida:
--   Bitmap Heap Scan on pedidos (rows=297083) (actual ... rows=300000)
--
-- Estimativa quase perfeita, e o plano MUDOU para Bitmap Heap Scan,
-- o caminho certo para "muitas linhas mas nao a maioria" (licao 02).
-- Neste dataset pequeno os tempos ficam parecidos; em tabelas grandes
-- com JOINs, um erro de estimativa assim vira query de minutos.
--
-- Licao: depois de cargas grandes (importacao, migration, backfill),
-- rode ANALYZE na tabela. Planos ruins "do nada" muitas vezes sao
-- estatisticas desatualizadas.

-- Desfaz o experimento.
DELETE FROM pedidos WHERE status = 'estornado';
DROP INDEX idx_pedidos_status;
ALTER TABLE pedidos RESET (autovacuum_enabled);
VACUUM ANALYZE pedidos;


-- ---------------------------------------------------------------------
-- BONUS: indices que existem mas ninguem usa
-- ---------------------------------------------------------------------
-- Em producao, rode isso para achar indices que so custam escrita e disco.
-- idx_scan = quantas vezes o indice foi usado desde o ultimo reset.
SELECT
    indexrelname                                   AS indice,
    idx_scan                                       AS vezes_usado,
    pg_size_pretty(pg_relation_size(indexrelid))   AS tamanho
FROM pg_stat_user_indexes
WHERE relname = 'pedidos'
ORDER BY idx_scan;
