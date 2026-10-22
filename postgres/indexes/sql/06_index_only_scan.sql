-- =====================================================================
-- 06_index_only_scan.sql  -  Responder SO com o indice, sem tocar na tabela
-- =====================================================================
--
-- Num Index Scan normal sao DOIS passos:
--   1. acha no indice o endereco da linha
--   2. vai na tabela buscar as outras colunas  <- isso custa caro
--
-- Se TODAS as colunas que a query pede ja estao dentro do indice,
-- o passo 2 pode ser pulado. Isso e o "Index Only Scan".
-- =====================================================================

\timing on

-- Indice da licao 04: (cliente_id, criado_em). Garante que ele existe.
CREATE INDEX IF NOT EXISTS idx_pedidos_cliente_data ON pedidos (cliente_id, criado_em);

-- Pede "valor", que NAO esta no indice -> precisa ir na tabela.
EXPLAIN (ANALYZE, BUFFERS)
SELECT cliente_id, criado_em, valor
FROM pedidos WHERE cliente_id BETWEEN 1000 AND 1100;
-- Esperado: Bitmap Heap Scan / Index Scan (vai na tabela).

-- ---------------------------------------------------------------------
-- INCLUDE: "carona" de colunas dentro do indice
-- ---------------------------------------------------------------------
-- INCLUDE guarda a coluna nas FOLHAS do indice, mas ela nao faz parte
-- da ordenacao. Serve so para evitar a ida a tabela.
-- Chamado de "covering index" (indice que cobre a query).
CREATE INDEX idx_pedidos_cliente_data_cover
    ON pedidos (cliente_id, criado_em) INCLUDE (valor);

EXPLAIN (ANALYZE, BUFFERS)
SELECT cliente_id, criado_em, valor
FROM pedidos WHERE cliente_id BETWEEN 1000 AND 1100;
-- Surpresa: provavelmente o plano AINDA e Bitmap Heap Scan no indice antigo!
-- O indice novo tem tudo que a query pede, mas o planejador nao o usou.
-- Por que? Leia abaixo.


-- ---------------------------------------------------------------------
-- O PAPEL DO VACUUM (spoiler do proximo topico: MVCC)
-- ---------------------------------------------------------------------
-- O Postgres guarda varias versoes de uma linha (MVCC). O indice NAO
-- sabe se a versao que ele aponta esta visivel para a sua transacao.
-- Quem sabe e o "visibility map", um mapa que marca paginas da tabela
-- como "todas as linhas aqui estao visiveis para todo mundo".
--
-- Pagina marcada  -> Index Only Scan confia no indice, nao vai na tabela.
-- Pagina nao marcada -> precisa ir na tabela conferir (Heap Fetch).
--
-- Nossa tabela acabou de ser criada e nunca passou VACUUM, entao
-- NENHUMA pagina esta marcada. O planejador sabe disso e conclui:
-- "Index Only Scan aqui iria na tabela para cada linha, nao compensa".
--
-- Quem atualiza o visibility map e o VACUUM.
VACUUM pedidos;

EXPLAIN (ANALYZE, BUFFERS)
SELECT cliente_id, criado_em, valor
FROM pedidos WHERE cliente_id BETWEEN 1000 AND 1100;
-- Esperado:
--   Index Only Scan using idx_pedidos_cliente_data_cover
--     Heap Fetches: 0
--     Buffers: shared hit=~14
--
-- "Heap Fetches" = quantas vezes ele PRECISOU ir na tabela mesmo assim.
-- Compare os Buffers: ~1960 paginas antes, ~14 agora. Mesmo resultado,
-- mais de 100x menos leitura.
--
-- Em producao o autovacuum faz isso sozinho. Tabelas com muitos
-- UPDATEs costumam ter Heap Fetches altos ate o autovacuum passar.

DROP INDEX idx_pedidos_cliente_data_cover;
