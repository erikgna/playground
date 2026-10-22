-- =====================================================================
-- 01_setup.sql  -  Criando o "banco" que vamos usar no laboratorio
-- =====================================================================
--
-- Vamos simular um banco (de dinheiro mesmo) com poucas contas.
-- Aqui NAO precisamos de milhoes de linhas. O assunto agora nao e
-- velocidade, e sim o que acontece quando DUAS pessoas mexem nos
-- mesmos dados AO MESMO TEMPO.
--
-- Rode com:
--   docker exec pg-mvcc psql -U postgres -d banco -f /sql/01_setup.sql
-- =====================================================================

DROP TABLE IF EXISTS contas;
DROP TABLE IF EXISTS plantao;
DROP TABLE IF EXISTS fila_emails;

-- ---------------------------------------------------------------------
-- Tabela 1: contas bancarias
-- ---------------------------------------------------------------------
-- Usada nas licoes de MVCC, isolamento, locks e deadlock.
CREATE TABLE contas (
    id      int PRIMARY KEY,
    titular text           NOT NULL,
    saldo   numeric(10,2)  NOT NULL
);

INSERT INTO contas VALUES
    (1, 'Ana',    1000.00),
    (2, 'Bruno',  1000.00),
    (3, 'Carla',  1000.00);

-- ---------------------------------------------------------------------
-- Tabela 2: escala de plantao de medicos
-- ---------------------------------------------------------------------
-- Usada na licao 05 (write skew). Regra de negocio do hospital:
-- "Pelo menos UM medico precisa estar de plantao".
CREATE TABLE plantao (
    medico      text    PRIMARY KEY,
    de_plantao  boolean NOT NULL
);

INSERT INTO plantao VALUES
    ('Dra. Alice', true),
    ('Dr. Bob',    true);

-- ---------------------------------------------------------------------
-- Tabela 3: fila de emails para enviar
-- ---------------------------------------------------------------------
-- Usada na licao 06 (SKIP LOCKED). Varios "workers" pegam emails
-- dessa fila ao mesmo tempo, e nenhum pode pegar o mesmo email que outro.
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
