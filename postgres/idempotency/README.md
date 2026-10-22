# POC: Operação idempotente com chave única

Checklist 3 do plano de estudos (Semanas 3–4, Concorrência e consistência).

Objetivo: entender **por que** um retry pode cobrar o cliente duas vezes, **por que** "verificar antes de
inserir" não resolve, e **como** uma chave única no banco resolve de verdade, inclusive com 10 requisições
iguais chegando ao mesmo tempo.

---

## 1. Os conceitos antes da prática

### O que é idempotência?

Uma operação é **idempotente** quando executar **1 vez ou 10 vezes dá o mesmo resultado final**.

| Operação | Idempotente? | Por quê |
|---|---|---|
| Apertar o botão do elevador | Sim | Apertar 5 vezes não chama 5 elevadores |
| `UPDATE contas SET saldo = 500` | Sim | Rodar de novo deixa 500 |
| `DELETE FROM pedidos WHERE id = 42` | Sim | Na 2ª vez não há nada para apagar |
| `UPDATE contas SET saldo = saldo - 100` | **Não** | Cada execução tira mais 100 |
| `INSERT INTO pagamentos ...` | **Não** | Cada execução cria um pagamento novo |

Na HTTP: `GET`, `PUT` e `DELETE` são idempotentes por definição. **`POST` não é.** E é justamente o `POST`
que cria pagamentos, pedidos, transferências.

### Por que isso importa? Porque retries acontecem

```
App do cliente                    Servidor                       Banco
     |  POST /pagamentos  R$100      |                              |
     |------------------------------>|  debita 100, grava pagamento |
     |                               |----------------------------->|  saldo 900
     |        resposta 201           |                              |
     |  <-------X  (wifi caiu)       |                              |
     |                               |                              |
     |  "não recebi resposta,        |                              |
     |   vou tentar de novo"         |                              |
     |  POST /pagamentos  R$100      |                              |
     |------------------------------>|  debita 100, grava pagamento |
     |                               |----------------------------->|  saldo 800  <- cobrou 2x
```

O cliente **não tem como saber** se a primeira tentativa deu certo. A única opção segura para ele é
tentar de novo. Então o **servidor** precisa ser capaz de reconhecer a repetição.

### A ideia da chave de idempotência

1. O **cliente** gera um identificador único (um UUID) para a **intenção** "quero pagar este pedido".
2. Manda esse identificador em **todas** as tentativas, no header `Idempotency-Key`.
3. O **servidor** guarda a chave junto com a resposta da primeira execução.
4. Se a mesma chave chegar de novo, o servidor **devolve a resposta guardada** sem executar nada.

```
POST /pagamentos
Idempotency-Key: 7f3c9e2a-4b1d-4c8e-9f2a-1e5d6c7b8a90
{ "conta": 1, "valor": 100 }
```

É exatamente assim que funcionam as APIs da Stripe, Adyen, PayPal e a maioria dos gateways de pagamento.

### Por que a chave precisa de `UNIQUE` no banco?

A primeira ideia de todo mundo é:

```ts
const existente = await repo.findOne({ chave })
if (existente) return existente
await repo.cobrar(...)
```

Isso se chama **check-then-act** (verificar e depois agir). Funciona com uma requisição por vez. Com duas
**ao mesmo tempo**:

```
Requisição A                       Requisição B
"existe pedido-x?"  -> não
                                   "existe pedido-x?"  -> não   (A ainda não gravou)
cobra e grava
                                   cobra e grava                <- duplicado
```

Entre o "verificar" e o "agir" existe uma janela, e outra requisição passa por ela.

A solução é juntar os dois passos em **um só, indivisível**: tentar **inserir** a chave numa coluna `UNIQUE`.
Quem decide quem ganha é o índice único do banco, e ele só deixa **um** passar:

```
Requisição A                       Requisição B
INSERT chave 'pedido-x'  -> ok
                                   INSERT chave 'pedido-x'  -> ESPERA (A ainda não fez commit)
cobra, grava resposta, COMMIT
                                   acorda: conflito! lê a resposta de A e devolve
```

### Os 4 ingredientes do padrão

| Ingrediente | Para que serve |
|---|---|
| Chave com `UNIQUE` / `PRIMARY KEY` | Garante que só uma requisição "ganha", mesmo em paralelo |
| Chave gravada **na mesma transação** que o efeito | Nunca fica "cobrou mas não gravou a chave" nem o contrário |
| Resposta salva junto da chave | O retry recebe **exatamente** a mesma resposta da 1ª vez |
| Hash dos dados da requisição | Detecta o cliente que reusa a chave com dados diferentes (devolve 422) |

---

## 2. Subindo o ambiente

Requisito: Docker.

```bash
cd postgres/idempotency
docker compose up -d
docker exec pg-idempotency psql -U postgres -d loja -f /sql/01_setup.sql
```

Postgres 16 na porta `5435`, banco `loja`, usuário/senha `postgres`/`postgres`.

Para as lições com dois terminais, abra dois lado a lado, cada um com:

```bash
docker exec -it pg-idempotency psql -U postgres -d loja
```

Nos arquivos, cada passo diz o terminal e a ordem (`-- [A] passo 1:`, `-- [B] passo 2:`).

> **Não rode as lições com `\i`**. Copie e cole passo a passo, no terminal indicado.
> Se algo der errado, rode `ROLLBACK;` nos dois terminais e o `01_setup.sql` de novo.

---

## 3. As lições (rode na ordem)

| Arquivo | Terminais | O que você aprende |
|---|---|---|
| `sql/01_setup.sql` | 1 | Cria as tabelas e as **3 versões** da função de cobrança. **Leia os comentários das funções**, é o coração da POC. |
| `sql/02_o_problema.sql` | 1 | Um retry simples cobra duas vezes. O que é idempotência e quem gera a chave. |
| `sql/03_verificar_antes.sql` | 2 | "Verificar antes de inserir" funciona sozinho e **quebra em paralelo**. |
| `sql/04_chave_unica.sql` | 2 | A solução. Retry, requisições simultâneas, falha no meio (`ROLLBACK`), chave reusada com outros dados, erro guardado. |
| `rajada.sh` | - | Dispara **10 cobranças iguais em paralelo** contra cada versão e mostra o resultado. |

```bash
./rajada.sh
```

---

## 4. O que foi observado nesta máquina

`./rajada.sh` (10 chamadas iguais de R$ 100 em paralelo, saldo inicial 1000):

| Versão | Pagamentos criados | Saldo final | Correto? |
|---|---|---|---|
| `cobrar_sem_chave` | 10 | 0.00 | Não |
| `cobrar_verificando_antes` | 10 | 0.00 | Não. Todas as 10 verificaram "não existe" antes de qualquer uma gravar |
| `cobrar` (chave única) | **1** | **900.00** | Sim. 1 resposta `201` e 9 respostas `201` com `"repetida": true`, todas com `pagamento_id: 1` |

Cenários com dois terminais:

| Cenário | Resultado |
|---|---|
| Lição 03: `[A]` cobra `pedido-2` sem commit, `[B]` repete | `[B]` travou no lock da conta, depois cobrou de novo. 2 pagamentos, saldo 800 |
| Lição 04: `[A]` cobra `pedido-2` sem commit, `[B]` repete | `[B]` travou **no insert da chave**. Após o `COMMIT` de `[A]`, devolveu a resposta de `[A]` |
| Lição 04: `[A]` faz `ROLLBACK` no meio | `[B]` destravou e virou a 1ª requisição. 1 pagamento. Curiosidade: `pagamento_id` foi 2, porque sequences não voltam no rollback |
| Lição 04: mesma chave, valor 999 em vez de 100 | `{"status": 422, "erro": "chave ja usada com outros dados"}` |
| Lição 04: `402 saldo insuficiente`, depósito, retry com a mesma chave | Continua `402` com `"repetida": true` |

---

## 5. Indo além do banco: e quando há uma chamada externa?

Na POC tudo acontece **dentro de uma transação do Postgres**, então o `ROLLBACK` desfaz tudo e a chave
some junto. Na vida real, cobrar normalmente significa **chamar um gateway** (Stripe, Adyen) pela rede,
e uma chamada HTTP **não pode** ficar dentro de uma transação (segura locks por segundos, e o gateway não
desfaz a cobrança no seu `ROLLBACK`).

Aí o padrão vira três passos, cada um na sua transação curta:

```
1. INSERT chave com status = 'processando'        -> COMMIT
2. chama o gateway (passando A MESMA chave para ele, que também é idempotente)
3. UPDATE chave SET status = 'concluido', resposta = ...  -> COMMIT
```

E surgem perguntas novas, que são ótimas de discutir em entrevista:

| Situação | O que fazer |
|---|---|
| Retry chega com a chave em `processando` | Responder `409 Conflict` ("ainda processando, tente depois"). Não executar de novo |
| Servidor caiu entre o passo 2 e o 3 | A chave fica presa em `processando`. Guarde `bloqueado_ate` e, após o prazo, permita retomar. Ao retomar, **consulte o gateway** com a mesma chave em vez de cobrar de novo |
| Gateway respondeu timeout | Você **não sabe** se cobrou. Nunca trate como falha. Repita com a mesma chave ou consulte o status |
| Tabela de chaves crescendo para sempre | Job que apaga chaves com mais de 24h (prazo da Stripe). Depois disso, a mesma chave vira uma requisição nova |

A regra que amarra tudo: **a idempotência precisa ir até o fim da cadeia**. Se o seu serviço é
idempotente mas chama um serviço que não é, o problema só mudou de lugar.

---

## 6. Resumo para levar para entrevista

1. **Idempotente** = executar N vezes tem o mesmo efeito que executar 1. `POST` não é por natureza.
2. **Retries são inevitáveis** (rede, timeout, clique duplo, load balancer, fila com entrega "at-least-once").
   O servidor precisa tolerá-los.
3. **Quem gera a chave é o cliente**, antes da 1ª tentativa, e repete a mesma em todos os retries.
4. **Check-then-act não é seguro** em concorrência. Verificar no código e depois inserir sempre tem janela.
5. **`UNIQUE` no banco é o árbitro**. `INSERT ... ON CONFLICT DO NOTHING` transforma "verificar + agir" em um passo atômico.
   A requisição concorrente **espera** o commit da primeira, e então vê o conflito.
6. **Chave e efeito na mesma transação**. Se falhar, os dois somem juntos e o retry tenta de novo.
7. **Guarde a resposta**, inclusive erros de negócio. Mesma chave = mesma resposta, sempre.
8. **Guarde um hash do corpo** e devolva `422` se a chave vier com dados diferentes.
9. **Com chamada externa**, use estados (`processando`/`concluido`), transações curtas e propague a chave para o serviço chamado.

---

## 7. Exercícios para fixar

Tente prever o resultado **antes** de rodar:

1. Em `cobrar_verificando_antes` (no `01_setup.sql`), troque o `pg_sleep(0.2)` por `pg_sleep(0)` e rode `./rajada.sh` algumas vezes. O bug some? Quantos
   pagamentos aparecem em média?
2. Corrija `cobrar_verificando_antes` **só** adicionando `CREATE UNIQUE INDEX ON pagamentos (chave);`. Rode a rajada.
   O que as 9 requisições perdedoras recebem? Por que isso é pior para o cliente do que a versão 3?
3. Mude `cobrar` para **não** guardar respostas de erro (só guardar quando o status for 201). Refaça o cenário 5
   da lição 04. Qual o risco dessa escolha?
4. Implemente o padrão da seção 5 com uma coluna `status` e `bloqueado_ate`, simulando o gateway com `pg_sleep(2)`
   **fora** da transação (três comandos separados no psql).
5. Escreva um job em SQL que apaga chaves com mais de 24h. Que índice essa query precisa para não fazer Seq Scan
   numa tabela com milhões de chaves? (Use o que você aprendeu em `postgres/indexes`.)
6. Implemente o mesmo endpoint em NestJS com um interceptor que lê o header `Idempotency-Key`.

---

## 8. Limpeza

```bash
docker compose down
```
