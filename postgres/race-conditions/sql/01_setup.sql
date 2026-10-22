-- =====================================================================
-- 01_setup.sql  -  A bilheteria que vamos usar no laboratorio
-- =====================================================================
--
-- Cenario: um show com POUCOS ingressos (10) e MUITA gente tentando
-- comprar ao mesmo tempo (30 pessoas). Pense em show da Taylor Swift
-- abrindo as vendas as 10:00 em ponto.
--
-- Regra de negocio que NUNCA pode ser quebrada:
--   vendas realizadas + ingressos disponiveis = 10
--   (ou seja: nao vender mais do que existe, e nao "perder" ingresso)
--
-- Vamos criar SEIS versoes da funcao "comprar", da pior para a melhor.
-- Todas recebem (id do evento, nome do comprador) e devolvem um texto:
--   'vendido'   -> comprou
--   'esgotado'  -> nao tinha mais ingresso
--   'conflito'  -> alguem mexeu no estoque ao mesmo tempo, tente de novo
--
--   1. comprar_ingenuo      -> le o estoque, calcula no codigo, grava
--                              (bug: LOST UPDATE, vende demais)
--   2. comprar_meio_certo   -> verifica antes, mas decrementa no banco
--                              (bug: CHECK-THEN-ACT, estoque negativo)
--   3. comprar_atomico      -> verificacao + decremento num UPDATE so
--                              (correto, o mais simples)
--   4. comprar_for_update   -> trava a linha antes de ler
--                              (correto, lock pessimista)
--   5. comprar_otimista     -> usa numero de versao, sem travar
--                              (correto, lock otimista + retry)
--   6. comprar_ingenuo rodando em SERIALIZABLE
--                              (correto, o banco detecta e aborta + retry)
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

-- ---------------------------------------------------------------------
-- Tabela 1: eventos (o "estoque" de ingressos)
-- ---------------------------------------------------------------------
-- disponiveis -> quantos ingressos ainda restam.
-- versao      -> um contador que sobe +1 a cada alteracao na linha.
--                So a versao 5 (lock otimista) usa. E como um "carimbo":
--                "eu li a linha quando ela estava na versao 7; so gravo
--                 se ela AINDA estiver na versao 7".
--
-- Repare: NAO colocamos CHECK (disponiveis >= 0). De proposito.
-- Queremos que os bugs aparecam. (Um dos exercicios e colocar.)
CREATE TABLE eventos (
    id          int PRIMARY KEY,
    nome        text NOT NULL,
    disponiveis int  NOT NULL,
    versao      int  NOT NULL DEFAULT 0
);

INSERT INTO eventos (id, nome, disponiveis) VALUES (1, 'Show no Allianz', 10);

-- ---------------------------------------------------------------------
-- Tabela 2: vendas (cada linha = um ingresso vendido)
-- ---------------------------------------------------------------------
CREATE TABLE vendas (
    id        bigserial PRIMARY KEY,
    evento_id int         NOT NULL REFERENCES eventos(id),
    comprador text        NOT NULL,
    criado_em timestamptz NOT NULL DEFAULT now()
);


-- =====================================================================
-- VERSAO 1: comprar_ingenuo  (LOST UPDATE)
-- =====================================================================
-- E o codigo que a maioria escreve com um ORM:
--
--   const evento = await repo.findOne(1)          // le: disponiveis = 10
--   if (evento.disponiveis <= 0) return 'esgotado'
--   evento.disponiveis = evento.disponiveis - 1   // calcula NA APLICACAO: 9
--   await repo.save(evento)                       // grava: disponiveis = 9
--   await vendas.insert(...)
--
-- O problema: o valor "10" foi lido e guardado numa variavel. Se 30
-- pessoas leem "10" ao mesmo tempo, as 30 calculam "9" e as 30 gravam
-- "9". Cada uma sobrescreve a anterior. Resultado:
--   - 30 vendas
--   - estoque diz 9
-- Isso se chama LOST UPDATE (atualizacao perdida): as escritas de 29
-- pessoas foram "perdidas", apagadas pela escrita seguinte.
--
-- O pg_sleep(0.1) simula o tempo da aplicacao entre ler e gravar
-- (validacoes, chamar servico de antifraude, etc). So aumenta a janela
-- para o bug aparecer sempre. Sem ele o bug existe, so e mais raro.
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
-- VERSAO 2: comprar_meio_certo  (CHECK-THEN-ACT)
-- =====================================================================
-- Alguem leu sobre lost update e corrigiu o UPDATE:
--
--   UPDATE eventos SET disponiveis = disponiveis - 1
--
-- Agora o calculo e feito PELO BANCO, em cima do valor ATUAL da linha,
-- e nao do valor que foi lido la atras. Nenhuma escrita se perde.
--
-- Mas a VERIFICACAO ("tem ingresso?") continua separada, la no SELECT.
-- 30 pessoas leem "10", as 30 passam no IF, as 30 decrementam.
-- Resultado:
--   - 30 vendas
--   - estoque diz -20   (pelo menos agora a conta "fecha"...)
--
-- A licao: nao basta a ESCRITA ser atomica. A DECISAO tambem precisa ser.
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
-- VERSAO 3: comprar_atomico  (CORRETO - o mais simples)
-- =====================================================================
-- A ideia: colocar a REGRA ("so se tiver ingresso") dentro do proprio
-- UPDATE, no WHERE:
--
--   UPDATE eventos SET disponiveis = disponiveis - 1
--   WHERE id = 1 AND disponiveis > 0
--
-- Por que isso funciona com 30 pessoas ao mesmo tempo?
--   1. O UPDATE da pessoa A trava a linha do evento.
--   2. As outras 29 tentam o UPDATE e ficam ESPERANDO na fila.
--   3. A faz COMMIT. A proxima da fila acorda e o Postgres RELE a linha
--      (no Read Committed, ele reavalia o WHERE com o valor novo).
--   4. Quando chegar a vez da 11a pessoa, disponiveis = 0, o WHERE
--      nao bate, o UPDATE afeta 0 linhas.
--
-- FOUND = true  -> o UPDATE afetou 1 linha -> comprei.
-- FOUND = false -> afetou 0 linhas         -> esgotado.
--
-- Verificar e agir viraram UM passo so. Nao existe mais janela.
-- Em ORM: repo.createQueryBuilder().update().set({ disponiveis: () =>
-- 'disponiveis - 1' }).where('id = :id AND disponiveis > 0').execute()
-- e olhar o "affected".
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
-- VERSAO 4: comprar_for_update  (CORRETO - lock pessimista)
-- =====================================================================
-- Igual a versao 1, com UMA palavra a mais no SELECT: FOR UPDATE.
--
--   SELECT disponiveis FROM eventos WHERE id = 1 FOR UPDATE
--
-- FOR UPDATE significa: "vou ler essa linha E pretendo altera-la.
-- Ninguem mais pode altera-la (nem ler com FOR UPDATE) ate eu terminar".
--
-- E como pegar a chave do banheiro: so uma pessoa entra por vez, as
-- outras esperam na porta. Quando a 1a sai (COMMIT), a 2a entra e le o
-- valor JA ATUALIZADO (9), e assim por diante.
--
-- Quando usar: quando a logica entre ler e gravar e complicada demais
-- para caber num UPDATE ... WHERE (varias regras, varias tabelas).
--
-- Custo: todo mundo fica em FILA. Se o trecho travado for lento
-- (o nosso pg_sleep), a fila inteira espera. Por isso a transacao com
-- FOR UPDATE tem que ser CURTA. Nunca chame API externa segurando lock.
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
-- VERSAO 5: comprar_otimista  (CORRETO - lock otimista)
-- =====================================================================
-- "Otimista" porque parte do principio que conflito e RARO: nao trava
-- nada para ler. So na hora de gravar confere se alguem mexeu.
--
--   1. Le disponiveis = 10 e versao = 0.
--   2. Faz seus calculos (sem lock nenhum).
--   3. Grava SO SE a versao ainda for 0:
--        UPDATE ... SET disponiveis = 9, versao = 1
--        WHERE id = 1 AND versao = 0
--   4. Se o UPDATE afetou 0 linhas, alguem gravou antes de mim
--      (a versao ja e 1). Devolve 'conflito' e o CLIENTE TENTA DE NOVO.
--
-- O banco nao resolve sozinho: quem chama precisa ter um loop de retry.
-- (O corrida.sh faz esse retry para voce ver quantas vezes acontece.)
--
-- Quando usar: conflito raro e leitura longa (ex: usuario editando um
-- formulario por 5 minutos; voce nao vai segurar lock por 5 minutos).
-- E o @VersionColumn do TypeORM e o "version" do Prisma/Hibernate.
--
-- Quando NAO usar: muita gente disputando a MESMA linha (nosso caso!).
-- Quase todo mundo vai dar conflito e retentar varias vezes.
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
-- VERSAO 6: nao e uma funcao nova!
-- =====================================================================
-- E a MESMA comprar_ingenuo, mas executada com isolamento SERIALIZABLE:
--
--   SET default_transaction_isolation = 'serializable';
--   SELECT comprar_ingenuo(1, 'ana');
--
-- No SERIALIZABLE o Postgres promete: "o resultado final vai ser igual
-- ao de alguma ordem em FILA (uma depois da outra)". Se ele perceber
-- que duas transacoes concorrentes nao cabem em nenhuma fila, ele
-- ABORTA uma delas com o erro:
--
--   ERROR: could not serialize access due to concurrent update
--   (SQLSTATE 40001)
--
-- Igual ao otimista, o cliente precisa pegar esse erro e tentar de novo.
-- A vantagem: voce nao muda NADA no codigo da regra de negocio. O banco
-- detecta qualquer tipo de corrida, ate as que voce nem imaginou.


SELECT * FROM eventos;
