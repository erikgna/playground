-- =====================================================================
-- 04_composite_index.sql  -  Indice com mais de uma coluna
-- =====================================================================
--
-- Indice composto = indice sobre (coluna_A, coluna_B).
--
-- Analogia: lista telefonica. Ela e ordenada por (sobrenome, nome).
--   * Achar "Silva, Ana"         -> facil (sobrenome e nome).
--   * Achar todos os "Silva"     -> facil (so o sobrenome, a 1a coluna).
--   * Achar todas as "Ana"       -> IMPOSSIVEL sem ler a lista inteira,
--                                   porque as Anas estao espalhadas
--                                   entre todos os sobrenomes.
--
-- Isso e a "regra do prefixo a esquerda" (leftmost prefix).
-- A ORDEM das colunas no indice importa muito.
-- =====================================================================

\timing on

-- Limpa indices das licoes anteriores para nao confundir os planos.
DROP INDEX IF EXISTS idx_pedidos_cliente;
DROP INDEX IF EXISTS idx_pedidos_criado_em;

-- Query de negocio: "pedidos de um cliente, do mais novo pro mais velho"
-- (tela "Meus Pedidos")

CREATE INDEX idx_pedidos_cliente_data ON pedidos (cliente_id, criado_em);

-- Dentro do indice, os dados ficam assim (ordenado pelas duas colunas):
--
--   (4241, 2025-01-03)
--   (4241, 2025-08-10)
--   (4242, 2024-11-20)   <- todas as entradas do 4242 ficam JUNTAS
--   (4242, 2025-02-14)      e JA ORDENADAS por data
--   (4242, 2025-09-01)
--   (4243, 2024-12-25)
--   ...

-- ---------------------------------------------------------------------
-- CASO 1: filtra pela 1a coluna e ordena pela 2a  -> perfeito
-- ---------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos
WHERE cliente_id = 4242
ORDER BY criado_em DESC
LIMIT 5;
-- Esperado: Index Scan Backward using idx_pedidos_cliente_data
--           Index Cond: (cliente_id = 4242)
--           Sem "Sort"! O indice ja entrega na ordem certa.

-- ---------------------------------------------------------------------
-- CASO 2: filtra pelas duas colunas -> perfeito
-- ---------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos
WHERE cliente_id = 4242
  AND criado_em >= now() - interval '180 days';
-- Esperado: Index Cond com AS DUAS condicoes.

-- ---------------------------------------------------------------------
-- CASO 3: filtra SO pela 2a coluna -> o indice nao ajuda (bem)
-- ---------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos
WHERE criado_em >= now() - interval '1 hour';
-- Esperado: Seq Scan (ou um Index Scan caro que le o indice inteiro).
-- E o caso "procurar todas as Anas na lista telefonica".
-- Para essa query voce precisaria de um indice com criado_em NA FRENTE.

-- ---------------------------------------------------------------------
-- REGRA PARA ESCOLHER A ORDEM DAS COLUNAS
-- ---------------------------------------------------------------------
--   1. Colunas comparadas com "=" vem PRIMEIRO.
--   2. Colunas de faixa (<, >, BETWEEN) ou de ORDER BY vem DEPOIS.
--   3. Um indice (A, B) atende queries por A e por (A, B).
--      Entao nao crie (A) separado se ja tem (A, B): e desperdicio.
--
-- Todo indice tem custo: ocupa disco e deixa INSERT/UPDATE/DELETE mais
-- lentos, porque cada escrita na tabela precisa atualizar cada indice.
