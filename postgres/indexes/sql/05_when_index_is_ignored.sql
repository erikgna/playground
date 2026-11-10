-- =====================================================================
-- 05_when_index_is_ignored.sql - "Criei o indice e nao funcionou!"
-- =====================================================================

\timing on

-- ---------------------------------------------------------------------
-- ARMADILHA 1: valor muito comum
-- ---------------------------------------------------------------------
CREATE INDEX idx_pedidos_status ON pedidos (status);

-- 'entregue' = 70% da tabela. Indice ignorado.
EXPLAIN (ANALYZE)
SELECT count(*) FROM pedidos WHERE status = 'entregue';
-- Esperado: Seq Scan.

-- 'cancelado' = 1% da tabela. Agora usa o indice.
EXPLAIN (ANALYZE)
SELECT count(*) FROM pedidos WHERE status = 'cancelado';
-- Esperado: usa idx_pedidos_status.

-- Mesmo indice, planos diferentes. O planejador sabe quanto
-- cada valor aparece. Veja:
SELECT most_common_vals, most_common_freqs
FROM pg_stats
WHERE tablename = 'pedidos' AND attname = 'status';

-- SOLUCAO: indice PARCIAL. Indexa so as linhas que interessam.
-- Fica bem menor.
DROP INDEX idx_pedidos_status;
CREATE INDEX idx_pedidos_pendentes ON pedidos (criado_em) WHERE status = 'pendente';

SELECT pg_size_pretty(pg_relation_size('idx_pedidos_pendentes')) AS tamanho_indice_parcial;

EXPLAIN (ANALYZE)
SELECT * FROM pedidos
WHERE status = 'pendente'
ORDER BY criado_em
LIMIT 20;
-- Esperado: Index Scan using idx_pedidos_pendentes.


-- ---------------------------------------------------------------------
-- ARMADILHA 2: funcao na coluna
-- ---------------------------------------------------------------------
CREATE INDEX idx_pedidos_email ON pedidos (email);

-- Funciona: busca o valor exato.
EXPLAIN (ANALYZE)
SELECT * FROM pedidos WHERE email = 'Cliente4242@Email.com';

-- NAO funciona: o indice guarda 'Cliente4242@Email.com',
-- nao a versao em minusculas.
EXPLAIN (ANALYZE)
SELECT * FROM pedidos WHERE lower(email) = 'cliente4242@email.com';
-- Esperado: Seq Scan.
--
-- Mesma coisa com: date(criado_em), valor + 10, cliente_id::text.

-- SOLUCAO: indice de EXPRESSAO (indexa o resultado da funcao).
CREATE INDEX idx_pedidos_email_lower ON pedidos (lower(email));

EXPLAIN (ANALYZE)
SELECT * FROM pedidos WHERE lower(email) = 'cliente4242@email.com';
-- Esperado: usa idx_pedidos_email_lower.
-- A estimativa (rows) ainda vem errada ate rodar "ANALYZE pedidos;".
--
-- Outra solucao: deixar a coluna "limpa" na busca.
--   date(criado_em) = '2025-01-01'
--   vira
--   criado_em >= '2025-01-01' AND criado_em < '2025-01-02'


-- ---------------------------------------------------------------------
-- ARMADILHA 3: LIKE comecando com %
-- ---------------------------------------------------------------------
-- O indice e ordenado do comeco do texto, como um dicionario.
-- 'cliente42%' -> sabe onde procurar.
-- '%42@email'  -> pode estar em qualquer lugar. Le tudo.
--
-- Para LIKE usar indice, crie com text_pattern_ops:
CREATE INDEX idx_pedidos_email_lower_like ON pedidos (lower(email) text_pattern_ops);

EXPLAIN (ANALYZE)
SELECT count(*) FROM pedidos WHERE lower(email) LIKE 'cliente4242%';
-- Esperado: usa o indice.
-- O Postgres troca "comeca com cliente4242" por
-- ">= cliente4242 e < cliente4243". Igual procurar no dicionario.

EXPLAIN (ANALYZE)
SELECT count(*) FROM pedidos WHERE lower(email) LIKE '%4242@email.com';
-- Esperado: Seq Scan. Busca no meio do texto precisa de outro
-- tipo de indice (GIN com pg_trgm).


-- Limpeza.
DROP INDEX IF EXISTS idx_pedidos_pendentes;
DROP INDEX IF EXISTS idx_pedidos_email;
DROP INDEX IF EXISTS idx_pedidos_email_lower;
DROP INDEX IF EXISTS idx_pedidos_email_lower_like;
