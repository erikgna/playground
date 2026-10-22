-- =====================================================================
-- 02_seq_scan_vs_index.sql  -  A primeira diferenca que um indice faz
-- =====================================================================
--
-- Pergunta de negocio: "quais sao os pedidos do cliente 4242?"
--
-- Vamos rodar a MESMA query duas vezes: sem indice e com indice.
-- =====================================================================

-- \timing faz o psql mostrar quanto tempo cada comando levou.
\timing on

-- ---------------------------------------------------------------------
-- PASSO 1: EXPLAIN sozinho (NAO executa a query, so mostra o plano)
-- ---------------------------------------------------------------------
-- EXPLAIN = "Postgres, me conta o que voce FARIA, mas nao faca."
-- E seguro rodar em producao, porque nada e executado.
EXPLAIN
SELECT * FROM pedidos WHERE cliente_id = 4242;

-- Saida esperada (parecida com):
--
--   Gather  (cost=1000.00..xxxxx rows=20 width=...)
--     Workers Planned: 2
--     ->  Parallel Seq Scan on pedidos  (cost=0.00..xxxxx rows=8 width=...)
--           Filter: (cliente_id = 4242)
--
-- Como ler:
--   * Le-se de DENTRO para FORA (a linha mais indentada roda primeiro).
--   * "Seq Scan"  = leitura sequencial = folhear o caderno INTEIRO.
--   * "Parallel"  = dividiu o trabalho entre varios processos (workers).
--   * "Gather"    = junta o resultado dos workers.
--   * "Filter"    = para cada linha lida, testa a condicao e descarta se falhar.
--   * cost=A..B   = unidade inventada pelo Postgres (NAO e milissegundo).
--                   A = custo ate devolver a 1a linha, B = custo total.
--                   Serve so para comparar planos entre si.
--   * rows=20     = quantas linhas ele ACHA que vai encontrar (estimativa).
--   * width       = tamanho medio de cada linha em bytes.


-- ---------------------------------------------------------------------
-- PASSO 2: EXPLAIN ANALYZE (EXECUTA de verdade e mede)
-- ---------------------------------------------------------------------
-- CUIDADO: ANALYZE executa a query. Se for um DELETE ou UPDATE, ele
-- vai apagar/alterar dados de verdade! Para testar escrita com seguranca:
--   BEGIN; EXPLAIN ANALYZE DELETE ...; ROLLBACK;
--
-- BUFFERS mostra quantas paginas de 8 KB foram lidas.
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos WHERE cliente_id = 4242;

-- Agora aparecem numeros REAIS ao lado das estimativas:
--
--   Parallel Seq Scan on pedidos (cost=... rows=8 ...) (actual time=X..Y rows=7 loops=3)
--     Filter: (cliente_id = 4242)
--     Rows Removed by Filter: 666660
--     Buffers: shared hit=... read=...
--   Execution Time: ~40 ms
--
-- Como ler:
--   * actual time=X..Y   = milissegundos reais (1a linha .. ultima linha).
--   * rows=7 loops=3     = cada um dos 3 processos achou ~7 linhas.
--                          Total real = rows * loops.
--   * Rows Removed by Filter: 666660
--                        = linhas lidas e JOGADAS FORA por cada processo.
--                          Lemos 2 milhoes de linhas para aproveitar ~20.
--                          Esse e o sinal classico de "falta um indice".
--   * shared hit         = paginas que ja estavam na memoria (cache).
--   * read               = paginas que tiveram que vir do disco (mais lento).
--   * Execution Time     = tempo total da query.


-- ---------------------------------------------------------------------
-- PASSO 3: criando o indice B-tree
-- ---------------------------------------------------------------------
-- O que e um B-tree? Imagine o indice remissivo no final de um livro:
-- as palavras estao em ORDEM ALFABETICA e cada uma aponta a pagina.
-- Voce nao le o livro inteiro: vai direto na letra, acha a palavra,
-- e pula para a pagina.
--
-- O B-tree e uma arvore assim:
--
--                     [ 50000 ]                      <- raiz
--                    /         \
--          [ 25000 ]             [ 75000 ]           <- galhos
--          /       \             /       \
--   [1..24999] [25000..49999] [50000..74999] [75000..100000]  <- folhas
--
-- Cada folha guarda o valor (cliente_id) + o endereco fisico da linha
-- na tabela (chamado CTID = pagina, posicao).
-- Para achar 4242: raiz -> esquerda -> esquerda -> folha. 3 ou 4 saltos,
-- mesmo com milhoes de linhas. Por isso B-tree e O(log n).
--
-- "B-tree" e o tipo padrao: CREATE INDEX sem dizer o tipo ja cria um B-tree.
CREATE INDEX idx_pedidos_cliente ON pedidos (cliente_id);

-- O indice ocupa espaco proprio no disco:
SELECT pg_size_pretty(pg_relation_size('idx_pedidos_cliente')) AS tamanho_indice;

-- Altura da arvore: quantos niveis ate a folha (precisa da extensao pageinspect).
CREATE EXTENSION IF NOT EXISTS pageinspect;
SELECT level + 1 AS niveis_da_arvore FROM bt_metap('idx_pedidos_cliente');
-- Com 2 milhoes de entradas, normalmente da 3. Ou seja: 3 paginas lidas
-- para achar qualquer cliente, contra milhares de paginas no Seq Scan.


-- ---------------------------------------------------------------------
-- PASSO 4: a mesma query, agora com indice
-- ---------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos WHERE cliente_id = 4242;

-- Saida esperada:
--
--   Bitmap Heap Scan on pedidos (actual time=... rows=20 loops=1)
--     Recheck Cond: (cliente_id = 4242)
--     Heap Blocks: exact=20
--     Buffers: shared hit=... read=...
--     ->  Bitmap Index Scan on idx_pedidos_cliente (actual ... rows=20)
--           Index Cond: (cliente_id = 4242)
--   Execution Time: ~0.1 ms
--
-- Como ler:
--   * "Index Cond" (e nao "Filter") = a condicao foi resolvida DENTRO do
--     indice. Nenhuma linha lida a toa.
--   * Bitmap Index Scan = percorre o indice e anota num "mapa de bits"
--     QUAIS paginas da tabela tem linhas interessantes.
--   * Bitmap Heap Scan  = vai na tabela (o "heap") e le so essas paginas,
--     em ordem fisica, evitando pular para frente e para tras no disco.
--   * Heap Blocks: exact=20 = leu ~20 paginas da tabela, em vez de todas.
--   * Recheck Cond = reconfere a condicao na linha. E rotina do bitmap.
--
-- Compare o Execution Time do PASSO 2 com o do PASSO 4.
-- Medido aqui: ~40 ms  ->  ~0.13 ms. Cerca de 300x mais rapido.


-- ---------------------------------------------------------------------
-- PASSO 5: Index Scan "puro" (sem bitmap)
-- ---------------------------------------------------------------------
-- Buscando por id (que e unico), o planejador sabe que vem 1 linha so.
-- Nao compensa montar bitmap: ele vai direto.
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM pedidos WHERE id = 123456;

-- Saida esperada:
--   Index Scan using pedidos_pkey on pedidos (actual ... rows=1 loops=1)
--     Index Cond: (id = 123456)
--     Buffers: shared hit=4
--
-- shared hit=4 -> 3 paginas do indice (raiz, galho, folha) + 1 da tabela.
-- Exatamente a altura da arvore + 1. A teoria batendo com a pratica.
--
-- Na PRIMEIRA execucao pode aparecer algo como "hit=3 read=4": o banco
-- acabou de subir, as paginas nao estavam no cache e ele tambem leu
-- paginas de controle do indice. Rode de novo e vira "hit=4".
-- Isso e "cache frio" vs "cache quente": sempre rode a query 2-3 vezes
-- antes de comparar tempos, senao voce mede o disco e nao o plano.
--
-- Resumo dos 3 jeitos de ler uma tabela:
--   Seq Scan          -> le tudo. Bom quando vai retornar boa parte da tabela.
--   Index Scan        -> indice, depois tabela, linha a linha. Bom para poucas linhas.
--   Bitmap Heap Scan  -> meio termo: muitas linhas, mas nao a maioria.
