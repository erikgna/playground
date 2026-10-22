-- =====================================================================
-- 05_when_index_is_ignored.sql  -  "Criei o indice e nao funcionou!"
-- =====================================================================
--
-- As armadilhas mais comuns no dia a dia.
-- =====================================================================

\timing on

-- ---------------------------------------------------------------------
-- ARMADILHA 1: baixa seletividade
-- ---------------------------------------------------------------------
CREATE INDEX idx_pedidos_status ON pedidos (status);

-- 'entregue' e 70% da tabela. O indice e ignorado (licao 03).
EXPLAIN (ANALYZE)
SELECT count(*) FROM pedidos WHERE status = 'entregue';
-- Esperado: Seq Scan.

-- 'cancelado' e 1% da tabela. Agora o indice vale a pena.
EXPLAIN (ANALYZE)
SELECT count(*) FROM pedidos WHERE status = 'cancelado';
-- Esperado: Bitmap Index Scan / Index Only Scan em idx_pedidos_status.
--
-- Mesmo indice, mesma coluna, planos diferentes!
-- O planejador sabe a frequencia de cada valor gracas ao ANALYZE.
-- Veja o que ele sabe:
SELECT most_common_vals, most_common_freqs
FROM pg_stats
WHERE tablename = 'pedidos' AND attname = 'status';

-- SOLUCAO elegante: INDICE PARCIAL.
-- Se voce so consulta pedidos 'pendente', indexe so eles.
-- Indice muito menor, mais rapido e mais barato de manter.
DROP INDEX idx_pedidos_status;
CREATE INDEX idx_pedidos_pendentes ON pedidos (criado_em) WHERE status = 'pendente';

SELECT pg_size_pretty(pg_relation_size('idx_pedidos_pendentes')) AS tamanho_indice_parcial;

EXPLAIN (ANALYZE)
SELECT * FROM pedidos
WHERE status = 'pendente'
ORDER BY criado_em
LIMIT 20;
-- Esperado: Index Scan using idx_pedidos_pendentes. Sem Sort, sem Filter.


-- ---------------------------------------------------------------------
-- ARMADILHA 2: funcao em cima da coluna
-- ---------------------------------------------------------------------
CREATE INDEX idx_pedidos_email ON pedidos (email);

-- Funciona: compara o valor exato que esta no indice.
EXPLAIN (ANALYZE)
SELECT * FROM pedidos WHERE email = 'Cliente4242@Email.com';
-- Esperado: Index Scan / Bitmap usando idx_pedidos_email.

-- NAO funciona: o indice guarda 'Cliente4242@Email.com', e nao
-- lower(email). O banco teria que calcular lower() de cada linha.
EXPLAIN (ANALYZE)
SELECT * FROM pedidos WHERE lower(email) = 'cliente4242@email.com';
-- Esperado: Seq Scan com "Filter: (lower(email) = ...)".
--
-- O mesmo acontece com:
--   WHERE date(criado_em) = '2025-01-01'     -> funcao na coluna
--   WHERE valor + 10 > 100                   -> conta na coluna
--   WHERE cliente_id::text = '4242'          -> conversao de tipo na coluna
--
-- SOLUCAO: indice de EXPRESSAO (indexa o resultado da funcao).
CREATE INDEX idx_pedidos_email_lower ON pedidos (lower(email));

EXPLAIN (ANALYZE)
SELECT * FROM pedidos WHERE lower(email) = 'cliente4242@email.com';
-- Esperado: agora usa idx_pedidos_email_lower.
--
-- Repare na estimativa: rows=10000, mas actual rows=24.
-- O Postgres ainda nao tem estatisticas sobre lower(email), entao chuta
-- 0.5% da tabela. Estatisticas de um indice de expressao so sao coletadas
-- no proximo ANALYZE. Rode "ANALYZE pedidos;" e repita: a estimativa cai
-- para perto de 20. (Erros de estimativa sao o tema da licao 07.)
--
-- Outra solucao: reescrever a query para deixar a coluna "limpa".
--   date(criado_em) = '2025-01-01'
--   vira
--   criado_em >= '2025-01-01' AND criado_em < '2025-01-02'


-- ---------------------------------------------------------------------
-- ARMADILHA 3: LIKE com % no comeco
-- ---------------------------------------------------------------------
-- O B-tree e ordenado do INICIO da string para o fim (como dicionario).
-- 'cliente42%' -> sei por onde comecar no dicionario.
-- '%42@email'  -> pode estar em qualquer lugar. Le tudo.
--
-- Detalhe importante: se o banco usa uma collation diferente de "C"
-- (o padrao costuma ser en_US.utf8), um indice normal NAO atende LIKE.
-- E preciso criar com text_pattern_ops:
CREATE INDEX idx_pedidos_email_lower_like ON pedidos (lower(email) text_pattern_ops);

EXPLAIN (ANALYZE)
SELECT count(*) FROM pedidos WHERE lower(email) LIKE 'cliente4242%';
-- Esperado: usa idx_pedidos_email_lower_like, com:
--   Index Cond: ((lower(email) ~>=~ 'cliente4242') AND (lower(email) ~<~ 'cliente4243'))
--   Filter: (lower(email) ~~ 'cliente4242%')
--
-- Olha que bonito: o Postgres TRANSFORMOU o LIKE numa FAIXA no B-tree.
-- "comeca com cliente4242" = "maior ou igual a cliente4242 e menor que
-- cliente4243". E exatamente como voce procura no dicionario.
-- O Filter depois so confirma (~~ e o nome interno do LIKE).

EXPLAIN (ANALYZE)
SELECT count(*) FROM pedidos WHERE lower(email) LIKE '%4242@email.com';
-- Esperado: Seq Scan. Para busca "no meio do texto" o caminho e
-- outro tipo de indice (GIN com pg_trgm), assunto para outra POC.


-- Limpeza dos indices desta licao.
DROP INDEX IF EXISTS idx_pedidos_pendentes;
DROP INDEX IF EXISTS idx_pedidos_email;
DROP INDEX IF EXISTS idx_pedidos_email_lower;
DROP INDEX IF EXISTS idx_pedidos_email_lower_like;
