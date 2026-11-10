-- =====================================================================
-- 01_setup.sql - A bilheteria
-- =====================================================================
-- 10 ingressos. 30 pessoas tentando comprar ao mesmo tempo.
--
-- Regra: vendas + disponiveis = 10, sempre.
--
-- 6 versoes da compra, da pior para a melhor. Todas respondem:
--   'vendido'  -> comprou
--   'esgotado' -> acabou
--   'conflito' -> alguem mexeu junto, tente de novo
--
--   1. comprar_ingenuo    -> ERRADO (lost update)
--   2. comprar_meio_certo -> ERRADO (estoque negativo)
--   3. comprar_atomico    -> certo, o mais simples
--   4. comprar_for_update -> certo, trava a linha
--   5. comprar_otimista   -> certo, com "tentar de novo"
--   6. comprar_ingenuo em SERIALIZABLE -> certo, o banco detecta
--
-- Rode com:
--   docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql
-- =====================================================================

DROP FUNCTION IF EXISTS comprar_ingenuo(int, text);
DROP FUNCTION IF EXISTS comprar_meio_certo(int, text);
DROP FUNCTION IF EXISTS comprar_atomico(int, text);
DROP FUNCTION IF EXISTS comprar_for_update(int, text);
DROP FUNCTION IF EXISTS comprar_otimista(int, text);
DROP TABLE IF EXISTS vendas;
DROP TABLE IF EXISTS eventos;

-- Estoque de ingressos.
-- versao: sobe +1 a cada mudanca. So a versao 5 usa.
-- Sem CHECK (disponiveis >= 0) de proposito: queremos ver os bugs.
CREATE TABLE eventos (
    id          int PRIMARY KEY,
    nome        text NOT NULL,
    disponiveis int  NOT NULL,
    versao      int  NOT NULL DEFAULT 0
);

INSERT INTO eventos (id, nome, disponiveis) VALUES (1, 'Show no Allianz', 10);

-- Cada linha = um ingresso vendido.
CREATE TABLE vendas (
    id        bigserial PRIMARY KEY,
    evento_id int         NOT NULL REFERENCES eventos(id),
    comprador text        NOT NULL,
    criado_em timestamptz NOT NULL DEFAULT now()
);


-- =====================================================================
-- VERSAO 1: comprar_ingenuo (ERRADO: lost update)
-- =====================================================================
-- O jeito mais comum de escrever:
--   1. le: 10
--   2. calcula no codigo: 10 - 1 = 9
--   3. grava: 9
--
-- Se 30 pessoas leem 10 juntas, as 30 gravam 9.
-- Resultado: 30 vendas, estoque 9.
--
-- pg_sleep(0.1) simula o tempo da aplicacao entre ler e gravar.
-- So deixa o bug mais facil de ver.
CREATE FUNCTION comprar_ingenuo(p_evento int, p_comprador text)
RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
    v_disponiveis int;
BEGIN
    SELECT disponiveis INTO v_disponiveis FROM eventos WHERE id = p_evento;

    IF v_disponiveis <= 0 THEN
        RETURN 'esgotado';
    END IF;

    PERFORM pg_sleep(0.1);

    UPDATE eventos SET disponiveis = v_disponiveis - 1 WHERE id = p_evento;

    INSERT INTO vendas (evento_id, comprador) VALUES (p_evento, p_comprador);
    RETURN 'vendido';
END $$;


-- =====================================================================
-- VERSAO 2: comprar_meio_certo (ERRADO: estoque negativo)
-- =====================================================================
-- Agora a conta e feita no banco: disponiveis - 1.
-- Nenhuma escrita se perde.
--
-- Mas a checagem "tem ingresso?" ainda usa o valor lido antes.
-- 30 leem 10, os 30 passam no IF, os 30 subtraem.
-- Resultado: 30 vendas, estoque -20.
--
-- Licao: a DECISAO tambem precisa ser feita no banco.
CREATE FUNCTION comprar_meio_certo(p_evento int, p_comprador text)
RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
    v_disponiveis int;
BEGIN
    SELECT disponiveis INTO v_disponiveis FROM eventos WHERE id = p_evento;

    IF v_disponiveis <= 0 THEN
        RETURN 'esgotado';
    END IF;

    PERFORM pg_sleep(0.1);

    UPDATE eventos SET disponiveis = disponiveis - 1 WHERE id = p_evento;

    INSERT INTO vendas (evento_id, comprador) VALUES (p_evento, p_comprador);
    RETURN 'vendido';
END $$;


-- =====================================================================
-- VERSAO 3: comprar_atomico (CERTO, o mais simples)
-- =====================================================================
-- A regra vai dentro do UPDATE:
--   UPDATE ... SET disponiveis = disponiveis - 1
--   WHERE id = 1 AND disponiveis > 0
--
-- Como funciona com 30 pessoas:
--   1. A 1a trava a linha. As outras esperam.
--   2. Quando ela termina, a proxima rele o valor novo.
--   3. Quando chegar a 0, o WHERE nao bate e nada muda.
--
-- FOUND = mudou 1 linha? Entao vendeu. Senao, esgotado.
CREATE FUNCTION comprar_atomico(p_evento int, p_comprador text)
RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_sleep(0.1);

    UPDATE eventos SET disponiveis = disponiveis - 1
    WHERE id = p_evento AND disponiveis > 0;

    IF NOT FOUND THEN
        RETURN 'esgotado';
    END IF;

    INSERT INTO vendas (evento_id, comprador) VALUES (p_evento, p_comprador);
    RETURN 'vendido';
END $$;


-- =====================================================================
-- VERSAO 4: comprar_for_update (CERTO, trava antes de ler)
-- =====================================================================
-- Igual a versao 1, com FOR UPDATE no SELECT.
-- "Vou ler e ja travo. Ninguem mexe ate eu terminar."
--
-- Como a chave do banheiro: um por vez.
-- O proximo so le depois que o anterior terminar, ja com o valor novo.
--
-- Use quando a regra e complicada demais para caber num UPDATE.
-- Custo: todos fazem fila. Mantenha a transacao curta.
CREATE FUNCTION comprar_for_update(p_evento int, p_comprador text)
RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
    v_disponiveis int;
BEGIN
    SELECT disponiveis INTO v_disponiveis FROM eventos WHERE id = p_evento FOR UPDATE;

    IF v_disponiveis <= 0 THEN
        RETURN 'esgotado';
    END IF;

    PERFORM pg_sleep(0.1);

    UPDATE eventos SET disponiveis = v_disponiveis - 1 WHERE id = p_evento;

    INSERT INTO vendas (evento_id, comprador) VALUES (p_evento, p_comprador);
    RETURN 'vendido';
END $$;


-- =====================================================================
-- VERSAO 5: comprar_otimista (CERTO, com "tentar de novo")
-- =====================================================================
-- Nao trava nada. So confere na hora de gravar.
--   1. le: disponiveis = 10, versao = 0
--   2. grava SO SE a versao ainda for 0
--   3. se mudou, alguem gravou antes -> devolve 'conflito'
--
-- Quem chama precisa tentar de novo (o corrida.sh faz isso).
--
-- Bom quando a disputa e rara.
-- Ruim quando todo mundo briga pela mesma linha (nosso caso).
CREATE FUNCTION comprar_otimista(p_evento int, p_comprador text)
RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
    v_disponiveis int;
    v_versao      int;
BEGIN
    SELECT disponiveis, versao INTO v_disponiveis, v_versao
    FROM eventos WHERE id = p_evento;

    IF v_disponiveis <= 0 THEN
        RETURN 'esgotado';
    END IF;

    PERFORM pg_sleep(0.1);

    UPDATE eventos
    SET disponiveis = v_disponiveis - 1, versao = v_versao + 1
    WHERE id = p_evento AND versao = v_versao;

    IF NOT FOUND THEN
        RETURN 'conflito';
    END IF;

    INSERT INTO vendas (evento_id, comprador) VALUES (p_evento, p_comprador);
    RETURN 'vendido';
END $$;


-- =====================================================================
-- VERSAO 6: nao e uma funcao nova
-- =====================================================================
-- E a comprar_ingenuo, rodando em SERIALIZABLE.
--
-- Nesse modo, o banco percebe a corrida e cancela um dos dois com:
--   ERROR: could not serialize access (codigo 40001)
--
-- Quem chama tenta de novo.
-- Vantagem: nao precisa mudar nada no codigo da regra.


SELECT * FROM eventos;
