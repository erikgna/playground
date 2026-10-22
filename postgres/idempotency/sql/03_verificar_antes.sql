-- =====================================================================
-- 03_verificar_antes.sql  -  A solucao ingenua: "olha antes de inserir"
-- =====================================================================
--
-- Primeira tentativa de solucao: antes de cobrar, procurar se ja existe
-- um pagamento com aquela chave. Veja o codigo de
-- cobrar_verificando_antes() no 01_setup.sql.
--
-- Em pseudo-codigo de aplicacao (NestJS, Express, etc) seria:
--
--   const existente = await repo.findOne({ chave })
--   if (existente) return existente
--   await repo.debitar(conta, valor)
--   return await repo.insert({ conta, valor, chave })
--
-- Vamos ver que isso funciona com UMA requisicao por vez e quebra com DUAS.
--
-- Antes de comecar, resete os dados:
--   docker exec pg-idempotency psql -U postgres -d loja -f /sql/01_setup.sql
--
-- Abra DOIS terminais [A] e [B]:
--   docker exec -it pg-idempotency psql -U postgres -d loja
-- =====================================================================


-- ---------------------------------------------------------------------
-- CENARIO 1: uma de cada vez -> funciona
-- ---------------------------------------------------------------------

-- [A] passo 1:
SELECT cobrar_verificando_antes('pedido-1', 1, 100);

-- [A] passo 2: retry com a mesma chave
SELECT cobrar_verificando_antes('pedido-1', 1, 100);
-- Devolveu o MESMO id. Nao cobrou de novo.

-- [A] passo 3:
SELECT saldo FROM contas WHERE id = 1;
-- 900. Perfeito... por enquanto.


-- ---------------------------------------------------------------------
-- CENARIO 2: duas ao mesmo tempo -> quebra
-- ---------------------------------------------------------------------
-- Aqui precisamos simular duas requisicoes chegando juntas.
-- Usamos BEGIN para "segurar" a transacao de [A] aberta.

-- [A] passo 4:
BEGIN;
SELECT cobrar_verificando_antes('pedido-2', 1, 100);
-- Executou, mas ainda NAO fez COMMIT. Para o resto do mundo,
-- o pagamento 'pedido-2' ainda nao existe.

-- [B] passo 5: o retry chega antes de [A] terminar
SELECT cobrar_verificando_antes('pedido-2', 1, 100);
-- O SELECT de [B] procurou 'pedido-2' e NAO achou (o de [A] nao tem
-- commit, e pelo MVCC ninguem enxerga dado sem commit).
-- Entao [B] seguiu em frente e tentou debitar a conta 1...
-- e TRAVOU, porque [A] esta segurando o lock da linha da conta 1.

-- [A] passo 6:
COMMIT;
-- [B] destravou e terminou. Com um id DIFERENTE do de [A].

-- [A] passo 7: o estrago
SELECT id, valor, chave FROM pagamentos WHERE chave = 'pedido-2';
-- 2 linhas com a mesma chave.
SELECT saldo FROM contas WHERE id = 1;
-- 700. Cobrou duas vezes.

-- ---------------------------------------------------------------------
-- A LICAO
-- ---------------------------------------------------------------------
-- "Verificar e depois agir" (check-then-act) nunca e seguro sozinho
-- quando ha concorrencia. Entre o "verificar" e o "agir" existe uma
-- janela de tempo, e outra requisicao pode passar por ela.
--
-- O lock da conta ate atrasou [B], mas nao impediu nada: [B] ja tinha
-- decidido "nao existe" antes de esperar.
--
-- Em producao isso acontece MUITO mais do que parece:
--   - o usuario clica duas vezes no botao "Pagar"
--   - o load balancer reenvia a requisicao para outro servidor
--   - o app faz retry agressivo com timeout curto
--   - duas instancias do mesmo worker consomem a mesma mensagem
--
-- Precisamos de algo que transforme "verificar + agir" em UM passo so,
-- indivisivel. No banco, isso e uma restricao UNIQUE.
