-- =====================================================================
-- 01_setup.sql - Cria os dados do laboratorio
-- =====================================================================
-- Com poucas linhas tudo e rapido e nao da para ver diferenca.
-- Por isso criamos 2 milhoes de pedidos falsos.
-- =====================================================================

DROP TABLE IF EXISTS pedidos;

CREATE TABLE pedidos (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- PRIMARY KEY ja cria um indice. Buscar por id ja e rapido.

    cliente_id  int         NOT NULL,
    -- ~100 mil clientes. Cada um tem ~20 pedidos (poucas linhas por cliente).

    status      text        NOT NULL,
    -- So 4 valores. Cada valor aparece em MUITAS linhas.

    email       text        NOT NULL,
    valor       numeric(10,2) NOT NULL,
    criado_em   timestamptz NOT NULL
);

-- Gera 2 milhoes de pedidos com valores aleatorios.
INSERT INTO pedidos (cliente_id, status, email, valor, criado_em)
SELECT
    (random() * 100000)::int + 1,

    -- 70% entregue, 20% enviado, 9% pendente, 1% cancelado
    CASE
        WHEN r < 0.70 THEN 'entregue'
        WHEN r < 0.90 THEN 'enviado'
        WHEN r < 0.99 THEN 'pendente'
        ELSE 'cancelado'
    END,

    'Cliente' || ((random() * 100000)::int + 1) || '@Email.com',
    -- Letras maiusculas de proposito. Usamos isso na licao 05.

    round((random() * 1000)::numeric, 2),

    now() - (random() * interval '730 days')
    -- datas dos ultimos 2 anos
FROM (SELECT random() AS r FROM generate_series(1, 2000000)) AS s;

-- ANALYZE: o Postgres conta e resume os dados (estatisticas).
-- O planejador usa isso para escolher o melhor caminho.
ANALYZE pedidos;

-- Tamanho da tabela.
SELECT
    count(*)                                         AS total_linhas,
    pg_size_pretty(pg_relation_size('pedidos'))      AS tamanho_tabela,
    pg_relation_size('pedidos') / 8192               AS paginas_de_8kb
FROM pedidos;
-- O Postgres guarda dados em paginas de 8 KB.
-- Sem indice, ele precisa ler todas essas paginas.
