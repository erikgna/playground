-- =====================================================================
-- 02_mvcc.sql  -  MVCC: o Postgres nunca apaga, ele cria versoes
-- =====================================================================
--
-- MVCC = Multi-Version Concurrency Control
--      = "Controle de concorrencia por MULTIPLAS VERSOES"
--
-- A ideia em uma frase:
--   Quando voce faz UPDATE, o Postgres NAO sobrescreve a linha.
--   Ele marca a linha antiga como "morta a partir da transacao X"
--   e escreve uma linha NOVA. As duas ficam no disco ao mesmo tempo.
--
-- Por que fazer isso? Porque assim quem esta LENDO continua vendo a
-- versao antiga, e quem esta ESCREVENDO cria a nova, sem um esperar
-- o outro. Resultado famoso:
--
--     "Leitor nao bloqueia escritor, escritor nao bloqueia leitor."
--
-- Analogia: um documento no Google Docs com historico de versoes.
-- Cada pessoa que abriu o documento num momento enxerga "aquela foto",
-- mesmo que alguem esteja editando.
--
-- Cada linha tem colunas ESCONDIDAS que guardam essa informacao:
--
--   xmin  -> numero da transacao que CRIOU esta versao da linha
--   xmax  -> numero da transacao que APAGOU/SUBSTITUIU esta versao
--            (0 = ninguem apagou, a versao esta viva)
--   ctid  -> endereco fisico da linha: (pagina, posicao na pagina)
--
-- Elas nao aparecem no SELECT *, mas voce pode pedir pelo nome.
-- =====================================================================


-- ---------------------------------------------------------------------
-- PARTE 1: olhando as colunas escondidas  (1 terminal so)
-- ---------------------------------------------------------------------

-- Toda transacao recebe um numero sequencial (transaction id, "xid").
-- Este comando mostra o numero da transacao atual:
SELECT txid_current();

-- Agora veja as colunas escondidas:
SELECT ctid, xmin, xmax, * FROM contas ORDER BY id;
-- Repare:
--   ctid = (0,1), (0,2), (0,3)  -> pagina 0, posicoes 1, 2 e 3
--   xmin = o mesmo numero nas 3 -> foram criadas pelo mesmo INSERT
--   xmax = 0                    -> ninguem apagou, estao vivas
--   (se xmax nao for 0 numa linha viva, e de uma transacao que tentou
--   alterar e fez ROLLBACK. O Postgres ignora, porque ela abortou.)


-- ---------------------------------------------------------------------
-- PARTE 2: UPDATE cria uma linha NOVA  (1 terminal so)
-- ---------------------------------------------------------------------

UPDATE contas SET saldo = saldo + 1 WHERE id = 1;

SELECT ctid, xmin, xmax, * FROM contas ORDER BY id;
-- Repare na conta 1:
--   ctid mudou de (0,1) para (0,4)  -> e uma linha FISICAMENTE NOVA
--   xmin mudou                      -> foi criada pela transacao do UPDATE
--
-- E a linha antiga em (0,1)? Ainda esta no disco! So nao aparece
-- porque esta marcada como morta. Ela virou uma "dead tuple"
-- (tupla morta = lixo esperando ser limpo).

-- Faca mais alguns updates e veja o ctid andando:
UPDATE contas SET saldo = saldo + 1 WHERE id = 1;
UPDATE contas SET saldo = saldo + 1 WHERE id = 1;
SELECT ctid, xmin, xmax, * FROM contas WHERE id = 1;

-- Quantas linhas mortas existem? O Postgres conta isso:
SELECT relname, n_live_tup AS vivas, n_dead_tup AS mortas
FROM pg_stat_user_tables
WHERE relname = 'contas';
-- (as estatisticas podem demorar ~1 segundo para atualizar)

-- Quem limpa o lixo e o VACUUM. Ele marca o espaco das linhas mortas
-- como reutilizavel. O "autovacuum" faz isso sozinho de tempos em tempos.
VACUUM contas;

SELECT relname, n_live_tup AS vivas, n_dead_tup AS mortas
FROM pg_stat_user_tables
WHERE relname = 'contas';

-- Licao pratica: tabela com MUITO UPDATE gera MUITO lixo.
-- Se o autovacuum nao der conta, a tabela "incha" (bloat): ocupa
-- muito mais disco que os dados reais e as queries ficam lentas.

-- Volta o saldo ao normal para as proximas licoes:
UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- PARTE 3: leitor e escritor ao mesmo tempo  (2 TERMINAIS)
-- ---------------------------------------------------------------------
--
-- Abra DOIS terminais, cada um com:
--   docker exec -it pg-mvcc psql -U postgres -d banco
--
-- Vamos chamar de [A] e [B]. Rode os passos NA ORDEM dos numeros,
-- no terminal indicado. Nao rode o arquivo inteiro com \i.
-- ---------------------------------------------------------------------

-- [A] passo 1: comeca uma transacao e altera o saldo, SEM commit.
BEGIN;
UPDATE contas SET saldo = 500 WHERE id = 1;
SELECT ctid, xmin, xmax, saldo FROM contas WHERE id = 1;
-- [A] ve saldo = 500 (ele mesmo fez a mudanca)

-- [B] passo 2: le a mesma conta.
SELECT ctid, xmin, xmax, saldo FROM contas WHERE id = 1;
-- [B] ve saldo = 1000 !!!
-- E NAO ficou travado esperando [A]. Respondeu na hora.
-- Repare: o ctid e diferente do que [A] viu, e xmax NAO e 0.
-- [B] esta lendo a versao ANTIGA, que [A] ja marcou como
-- "vou substituir" (xmax = numero da transacao de [A]).
-- Mas como [A] ainda nao fez commit, para [B] a versao antiga vale.
--
-- Isso e o MVCC em acao: duas versoes da mesma linha existindo juntas.

-- [A] passo 3: confirma.
COMMIT;

-- [B] passo 4: le de novo.
SELECT ctid, xmin, xmax, saldo FROM contas WHERE id = 1;
-- Agora [B] ve 500. A versao nova "ganhou" porque teve commit.

-- Volta ao normal:
UPDATE contas SET saldo = 1000 WHERE id = 1;


-- ---------------------------------------------------------------------
-- PARTE 4: ROLLBACK e de graca  (1 terminal so)
-- ---------------------------------------------------------------------
-- Como o UPDATE nao sobrescreveu nada, desfazer e trivial:
-- o Postgres so precisa lembrar que aquela transacao "abortou",
-- e a versao nova vira lixo. A antiga continua valendo.

BEGIN;
UPDATE contas SET saldo = 0 WHERE id = 2;
SELECT saldo FROM contas WHERE id = 2;
ROLLBACK;
SELECT saldo FROM contas WHERE id = 2;
-- Voltou para 1000, mas deixou 1 linha morta para o VACUUM limpar.
