-- =====================================================================
-- 03_range_and_order.sql  -  B-tree e ORDENADO: faixas e ORDER BY
-- =====================================================================
--
-- O superpoder do B-tree nao e so achar um valor exato.
-- Como as folhas estao em ORDEM e ligadas umas as outras (como uma
-- lista), ele tambem serve para:
--   * faixas:   BETWEEN, <, >, <=, >=
--   * ordenacao: ORDER BY  (ja vem ordenado, nao precisa ordenar!)
--   * prefixo:  LIKE 'abc%'  (com o operador certo, ver licao 05)
-- =====================================================================

\timing on

-- ---------------------------------------------------------------------
-- CENARIO: "os 10 pedidos mais recentes"
-- Query muito comum em telas de listagem / paginacao.
-- ---------------------------------------------------------------------

-- SEM indice em criado_em:
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, valor, criado_em
FROM pedidos
ORDER BY criado_em DESC
LIMIT 10;

-- Saida esperada:
--   Limit
--     ->  Gather Merge
--           ->  Sort  (Sort Key: criado_em DESC)
--                 Sort Method: top-N heapsort  Memory: 25kB
--                 ->  Parallel Seq Scan on pedidos
--   Execution Time: ~85 ms
--
-- Traducao: leu os 2 milhoes, ordenou, e devolveu so 10.
-- "top-N heapsort" = otimizacao: ele so guarda os 10 maiores enquanto le,
-- mas ainda precisa LER tudo.

CREATE INDEX idx_pedidos_criado_em ON pedidos (criado_em);

-- COM indice:
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, valor, criado_em
FROM pedidos
ORDER BY criado_em DESC
LIMIT 10;

-- Saida esperada:
--   Limit (actual ... rows=10)
--     ->  Index Scan Backward using idx_pedidos_criado_em on pedidos
--   Execution Time: ~0.05 ms
--
-- Traducao: foi ate a ponta direita da arvore (datas mais novas) e
-- andou para tras pelas folhas ate pegar 10. Nao existe "Sort" no plano!
-- "Backward" = o indice foi criado em ordem crescente (ASC), mas o
-- B-tree consegue ser percorrido nos dois sentidos. Nao precisa criar
-- um indice DESC separado.


-- ---------------------------------------------------------------------
-- CENARIO: faixa de datas
-- ---------------------------------------------------------------------

-- Faixa PEQUENA (1 dia ~ 2.700 linhas): usa o indice.
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM pedidos
WHERE criado_em >= now() - interval '1 day';

-- Faixa ENORME (1 ano ~ 1 milhao de linhas): o planejador IGNORA o indice.
EXPLAIN (ANALYZE, BUFFERS)
SELECT sum(valor) FROM pedidos
WHERE criado_em >= now() - interval '365 days';

-- Por que ignorou?
-- Ler pelo indice significa: pegar o endereco no indice, PULAR para a
-- pagina da tabela, voltar ao indice, pular para outra pagina...
-- Isso e "leitura aleatoria". Para poucas linhas e otimo.
-- Para metade da tabela, sai mais barato ler tudo em sequencia
-- (leitura sequencial e muito mais rapida que aleatoria).
--
-- Regra pratica: indice ajuda quando a query retorna uma FRACAO
-- PEQUENA da tabela (algo como < 5-10%, depende do caso).
-- Quem decide e o planejador, comparando o "cost" de cada caminho.


-- ---------------------------------------------------------------------
-- EXPERIMENTO: forcando o planejador a usar o indice
-- ---------------------------------------------------------------------
-- enable_seqscan = off NAO proibe Seq Scan, so deixa ele caríssimo
-- no calculo. Use APENAS para estudar, nunca em producao.
SET enable_seqscan = off;

EXPLAIN (ANALYZE, BUFFERS)
SELECT sum(valor) FROM pedidos
WHERE criado_em >= now() - interval '365 days';

RESET enable_seqscan;

-- Compare o Execution Time com a query anterior.
-- Se o forcado ficou mais lento (ou parecido), o planejador acertou.
-- E assim que se valida se o planejador esta tomando boas decisoes.
