-- =====================================================================
-- 01_setup.sql  -  Criando os dados que vamos usar no laboratorio
-- =====================================================================
--
-- Para estudar indices precisamos de MUITOS dados. Com 100 linhas o
-- Postgres le tudo em microssegundos e nenhuma diferenca aparece.
-- Por isso vamos criar 2 milhoes de pedidos falsos.
--
-- Pense na tabela como um caderno gigante onde cada linha e um pedido
-- escrito na ordem em que chegou. Sem indice, para achar algo, o banco
-- precisa folhear o caderno inteiro, pagina por pagina.
-- =====================================================================

DROP TABLE IF EXISTS pedidos;

CREATE TABLE pedidos (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- PRIMARY KEY cria automaticamente um indice B-tree chamado
    -- pedidos_pkey. Ou seja: buscar por id ja e rapido desde o inicio.

    cliente_id  int         NOT NULL,
    -- ~100 mil clientes diferentes. Cada cliente tem ~20 pedidos.
    -- Isso e "alta seletividade": filtrar por um cliente retorna POUCAS linhas.

    status      text        NOT NULL,
    -- So 4 valores possiveis. Isso e "baixa seletividade": filtrar por
    -- status retorna MUITAS linhas. Guarde isso, vai importar depois.

    email       text        NOT NULL,
    valor       numeric(10,2) NOT NULL,
    criado_em   timestamptz NOT NULL
);

-- generate_series(1, 2000000) gera os numeros de 1 ate 2.000.000,
-- e para cada numero inserimos um pedido com valores aleatorios.
INSERT INTO pedidos (cliente_id, status, email, valor, criado_em)
SELECT
    (random() * 100000)::int + 1,

    -- Distribuicao desigual de status, como na vida real:
    -- 70% entregue, 20% enviado, 9% pendente, 1% cancelado
    CASE
        WHEN r < 0.70 THEN 'entregue'
        WHEN r < 0.90 THEN 'enviado'
        WHEN r < 0.99 THEN 'pendente'
        ELSE 'cancelado'
    END,

    'Cliente' || ((random() * 100000)::int + 1) || '@Email.com',
    -- Repare no "C" e "E" maiusculos. Vamos usar isso na licao 05.

    round((random() * 1000)::numeric, 2),

    now() - (random() * interval '730 days')
    -- datas espalhadas pelos ultimos 2 anos
FROM (SELECT random() AS r FROM generate_series(1, 2000000)) AS s;

-- ANALYZE faz o Postgres "olhar" a tabela e montar estatisticas:
-- quantas linhas existem, quais valores sao mais comuns, etc.
-- O PLANEJADOR (a parte do banco que decide COMO executar a query)
-- usa essas estatisticas para escolher o melhor caminho.
-- Sem estatisticas ele chuta, e chuta mal.
ANALYZE pedidos;

-- Confere o tamanho da tabela no disco.
SELECT
    count(*)                                         AS total_linhas,
    pg_size_pretty(pg_relation_size('pedidos'))      AS tamanho_tabela,
    pg_relation_size('pedidos') / 8192               AS paginas_de_8kb
FROM pedidos;
-- O Postgres guarda dados em PAGINAS de 8 KB. Ler uma tabela inteira
-- significa ler todas essas paginas. Esse numero e o "custo" de nao ter indice.
