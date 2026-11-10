-- =====================================================================
-- 01_setup.sql - Cria as tabelas do laboratorio
-- =====================================================================
-- Poucas linhas. O assunto aqui e o que acontece quando DUAS
-- pessoas mexem nos mesmos dados ao mesmo tempo.
--
-- Rode com:
--   docker exec pg-mvcc psql -U postgres -d banco -f /sql/01_setup.sql
-- =====================================================================

DROP TABLE IF EXISTS contas;
DROP TABLE IF EXISTS plantao;
DROP TABLE IF EXISTS fila_emails;

-- Contas bancarias. Usada em quase todas as licoes.
CREATE TABLE contas (
    id      int PRIMARY KEY,
    titular text           NOT NULL,
    saldo   numeric(10,2)  NOT NULL
);

INSERT INTO contas VALUES
    (1, 'Ana',    1000.00),
    (2, 'Bruno',  1000.00),
    (3, 'Carla',  1000.00);

-- Plantao de medicos. Usada na licao 05.
-- Regra: pelo menos 1 medico de plantao.
CREATE TABLE plantao (
    medico      text    PRIMARY KEY,
    de_plantao  boolean NOT NULL
);

INSERT INTO plantao VALUES
    ('Dra. Alice', true),
    ('Dr. Bob',    true);

-- Fila de emails. Usada na licao 06.
-- Varios workers pegam emails, sem pegar o mesmo.
CREATE TABLE fila_emails (
    id      int  PRIMARY KEY,
    destino text NOT NULL,
    enviado boolean NOT NULL DEFAULT false
);

INSERT INTO fila_emails (id, destino)
SELECT n, 'cliente' || n || '@email.com'
FROM generate_series(1, 10) AS n;

SELECT * FROM contas ORDER BY id;
SELECT * FROM plantao;
SELECT count(*) AS emails_na_fila FROM fila_emails;
