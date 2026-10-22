# POC: Retries, duplicatas e falhas parciais

Checklist 5 do plano de estudos (Semanas 3–4, Concorrência e consistência).

> Documentar como tratar retries, duplicatas e falhas parciais.

Este README **é** a documentação pedida no checklist. As lições SQL e o `retry.sh` são o laboratório
para você ver cada regra acontecendo, em vez de só acreditar nela.

Pré-requisito: ter feito `postgres/idempotency` (checklist 3). Aqui a chave de idempotência é usada
como ferramenta, não explicada do zero.

---

## 1. Os três problemas, em uma frase cada

| Problema | O que é | Pergunta que ele faz |
|---|---|---|
| **Retry** | Tentar de novo algo que falhou | *Quando* vale repetir, *quantas vezes*, e com *quanto intervalo*? |
| **Duplicata** | A mesma operação chegando 2+ vezes | Como garantir que o **efeito** acontece 1 vez só? |
| **Falha parcial** | Uma operação de vários passos que para no meio | Como nunca ficar num estado “meio feito” sem saber? |

Eles são **um problema só visto de três ângulos**:

```
falha parcial  --->  alguém precisa tentar de novo (retry)
retry          --->  gera duplicatas
duplicatas     --->  precisam ser inofensivas (idempotência)
```

Você não resolve um sem os outros. Retry sem idempotência cobra duas vezes. Idempotência sem retry
deixa operações pela metade.

---

## 2. A ideia que muda tudo: timeout não é falha, é **“não sei”**

```
Cliente                         Servidor
   | -- cobrar R$100 --X        |                caso "ida": servidor NUNCA recebeu
   |    (timeout)               |

   | -- cobrar R$100 ---------> | cobrou, COMMIT  caso "volta": servidor COBROU
   |    (timeout)      X------- |                 e a resposta se perdeu
```

Do lado do cliente, os dois casos são **idênticos**: um timeout. Ele não tem como saber se a cobrança
aconteceu. Então só existem duas opções:

1. Desistir e talvez deixar o cliente sem o produto que ele pagou.
2. Tentar de novo e talvez cobrar duas vezes.

A única saída boa é tornar a opção 2 segura. **Por isso retry e idempotência andam sempre juntos.**

O `retry.sh` simula exatamente isso. Resultado observado nesta máquina:

| Cenário | Rede | Pagamentos | Saldo final |
|---|---|---|---|
| Retry **sem** chave | volta, ida, ok | **2** | 800.00 (cobrou 2x) |
| Retry **com** chave | volta, ida, ok | **1** | 900.00 (3ª tentativa recebeu `"repetida": true`) |

---

## 3. Retries: a política

### 3.1 O que repetir e o que não repetir

| Resposta | Tipo | Repetir? | Por quê |
|---|---|---|---|
| Timeout, conexão recusada | Transitório | Sim, **só se a operação for idempotente** | Não sabemos se aconteceu |
| `500`, `502`, `503`, `504` | Transitório | Sim | Problema do servidor, pode passar |
| `429 Too Many Requests` | Transitório | Sim, respeitando o header `Retry-After` | Você está rápido demais |
| `400`, `401`, `403`, `404`, `422` | Permanente | **Não** | O problema está no pedido. Repetir dá o mesmo erro |
| `402 saldo insuficiente`, `409 conflito` | Regra de negócio | **Não** | Idem |
| Deadlock / serialization failure no Postgres | Transitório | Sim, a **transação inteira** | O banco abortou de propósito para você repetir |

No `retry.sh`, isso é a função `deve_repetir`. Cenário 3: um `402` encerra na **1ª tentativa**.

### 3.2 Quantas vezes e com que intervalo

```
tentativa:   1      2      3      4      5
espera:        100ms  200ms  400ms  800ms      (backoff exponencial, teto de 1s)
com jitter:    ~70ms  ~160ms ~310ms ~600ms     (sorteado entre metade e o total)
```

- **Backoff exponencial**: cada espera dobra. Dá tempo para o servidor se recuperar em vez de martelá-lo.
- **Jitter** (aleatoriedade): se 1000 clientes falham juntos e todos esperam exatamente 200ms, eles
  voltam juntos e derrubam o servidor de novo. O sorteio espalha as tentativas.
- **Limite de tentativas**: nunca repita para sempre. Cenário 4 do `retry.sh` desiste após 5.
- **Prazo total** (deadline): além do número de tentativas, limite o tempo total. Um usuário esperando
  uma tela não aguenta 2 minutos de retries.

### 3.3 Onde fazer retry: **em uma camada só**

```
App -> API -> Serviço A -> Serviço B
 3x     3x       3x           = até 27 chamadas no Serviço B para 1 clique
```

Retry em todas as camadas **multiplica** a carga justamente quando o sistema já está sofrendo
(“retry storm”). Escolha uma camada (normalmente a mais externa, ou o consumidor da fila) e deixe as
outras falharem rápido.

### 3.4 E depois de desistir?

| Contexto | O que fazer |
|---|---|
| Requisição de usuário | Devolver erro claro. Se foi timeout, dizer “não sabemos se concluiu, confira antes de tentar de novo” |
| Mensagem de fila | Mandar para uma **dead-letter queue** (DLQ) para investigação. Assunto do checklist 6 |
| Job agendado | Registrar a falha e deixar a próxima execução tentar. Alertar se repetir muito |

---

## 4. Duplicatas: de onde vêm e como neutralizar

### 4.1 De onde vêm

| Origem | Como acontece |
|---|---|
| Retry do cliente | Seção 2: a resposta se perdeu e ele repetiu |
| Clique duplo | Usuário impaciente |
| Load balancer / proxy | Alguns repetem requisições sozinhos em caso de timeout |
| Fila *at-least-once* | O consumidor processou, caiu antes do *ack*, a fila reentregou (lição 03) |
| Job de recuperação | Reprocessa algo que, na verdade, outro processo estava terminando |

**Não existe entrega exactly-once.** Existe *efeito* exactly-once = entrega at-least-once + receptor
idempotente.

### 4.2 As ferramentas

| Ferramenta | Onde usar | Lição |
|---|---|---|
| **Chave de idempotência** (`Idempotency-Key`) | Entrada da API. O cliente gera, repete em todo retry | `retry.sh`, POC `idempotency` |
| **Inbox** (tabela `mensagens_processadas`) | Consumidor de fila. Registra o ID da mensagem | 03, cenários 2 e 3 |
| **UPDATE condicional** (`WHERE status = 'esperado'`) | Mudança de estado. “0 linhas” = alguém já fez | 02 parte 3, 04 cenário 3 |
| **Idempotência natural** | Escrever o efeito como estado final (`SET status = 'pago'`), não como incremento (`total + 10`) | 03, cenário 5 |
| **Chave propagada para o sistema externo** | Toda chamada externa que tem efeito (gateway, email) | 04, cenário 2 |

### 4.3 A regra de ouro do inbox: registro e efeito na **mesma transação**

| Ordem | Se cair no meio | Resultado |
|---|---|---|
| Marca como processada, **depois** faz o efeito | Marcou, não fez | Mensagem **perdida** (lição 03, cenário 4) |
| Faz o efeito, **depois** marca | Fez, não marcou | Efeito **duplicado** |
| Os dois na mesma transação | Os dois somem juntos | A reentrega faz tudo de novo, certo |

E quando a mensagem é duplicada, o consumidor **faz ack mesmo assim**. Duplicata é sucesso, não erro.

---

## 5. Falhas parciais: o checkout de vários passos

### 5.1 Caso fácil: todos os passos no mesmo banco

**Use uma transação.** Ponto. (Lição 02.)

| Sem transação | Com transação |
|---|---|
| Debitou, estoque falhou, pedido ficou `criado`. Saldo 900 e **nenhum erro visível depois** | Estoque falhou, `ROLLBACK`, saldo continua igual. Pode repetir com segurança |

No NestJS: `dataSource.transaction(async (manager) => { ... })`. Um bug comum é usar o repositório
global (`this.repo.save()`) dentro do callback em vez do `manager`: aquele `save` fica **fora** da transação.

### 5.2 Caso difícil: um passo é externo (gateway, outro serviço, email)

Não dá para pôr numa transação: o seu `ROLLBACK` não desfaz a cobrança no Stripe, e segurar uma
transação aberta durante uma chamada de rede trava o banco. Então:

```
T1  UPDATE pedido criado -> pagando  WHERE status = 'criado'      COMMIT
G   gateway.cobrar(chave = 'pedido-1')                            (externo)
T2  baixa estoque + pedido pagando -> pago  WHERE status = 'pagando'  COMMIT
```

E quatro peças fazem isso aguentar quedas (lição 04):

| Peça | Para que serve |
|---|---|
| **Estado intermediário** (`pagando`) | Torna a falha **visível**. Sem ele, um pedido “cobrado e não pago” é indistinguível de um “nunca tentado” |
| **Chave determinística no gateway** (`'pedido-' + id`) | Permite repetir G sem saber se a 1ª vez funcionou. Chave aleatória por tentativa **não serve** |
| **Job de recuperação** | Acha pedidos parados em `pagando` há mais de X tempo e termina o trabalho (repete G, depois T2) |
| **Compensação** | Quando seguir em frente é impossível (sem estoque), desfaz o que foi feito: estorno + `cancelado`. Essa é a ideia do padrão **Saga** |

### 5.3 Ordem de gravação: estado final **por último**

Lição 04, cenário 4: **estorna primeiro, marca `cancelado` depois.**

- Se cair entre os dois: o pedido continua `pagando`, o job tenta de novo, o estorno é idempotente. OK.
- Se fosse ao contrário: marcou `cancelado`, caiu, o estorno nunca roda, e o job não acha nada porque
  o pedido já parece resolvido. Cliente sem o dinheiro.

> Enquanto o estado for intermediário, alguém ainda pode terminar o trabalho.
> Estado final antes do efeito = trabalho esquecido.

### 5.4 Outra falha parcial clássica: banco + fila

```ts
await repo.save(pedido)            // COMMIT no Postgres
await rabbit.publish('pedido.pago') // e se cair entre os dois?
```

O pedido está pago, mas nenhum email, nenhum ponto, nenhum sistema avisado. A solução é o
**transactional outbox**: gravar a mensagem numa tabela `outbox` **na mesma transação** do pedido, e um
processo separado publica dali. É o checklist 7 do plano.

---

## 6. O playbook: checklist para qualquer operação nova

Antes de subir um endpoint ou consumidor que **muda dados**, responda:

1. **Ela pode ser chamada duas vezes?** (Sim, sempre.) O que acontece se for?
2. **Qual é a chave de idempotência?** Quem a gera? Ela é a mesma em todos os retries?
3. **A operação tem mais de um passo?** Estão todos no mesmo banco? Então uma transação.
4. **Algum passo é externo?** Então:
   - existe um estado intermediário que mostra “comecei e não terminei”?
   - a chamada externa recebe uma chave determinística?
   - existe um job que acha e termina operações paradas?
   - se não der para terminar, qual é a compensação?
5. **Mudanças de estado usam UPDATE condicional** e tratam “0 linhas afetadas”?
6. **Quais erros são transitórios e quais são permanentes?** Só os transitórios têm retry.
7. **Retry em qual camada?** Uma só, com backoff, jitter, limite de tentativas e prazo total.
8. **Depois de desistir, para onde vai?** DLQ, alerta, erro claro para o usuário.
9. **Consigo ver o problema?** Métrica de quantos itens estão parados em estado intermediário e há
   quanto tempo. Um alerta quando isso crescer.

---

## 7. Subindo o ambiente

Requisito: Docker.

```bash
cd postgres/retries-falhas-parciais
docker compose up -d
docker exec pg-retries psql -U postgres -d loja -f /sql/01_setup.sql
```

Postgres 16 na porta `5437`, banco `loja`, usuário/senha `postgres`/`postgres`.

Terminal interativo (abra dois lado a lado nas lições com `[A]` e `[B]`):

```bash
docker exec -it pg-retries psql -U postgres -d loja
```

> Copie e cole passo a passo. Não rode as lições com `\i`. Se algo der errado, `ROLLBACK;` nos dois
> terminais e rode o `01_setup.sql` de novo.

## 8. As lições (rode na ordem)

| Arquivo | Terminais | O que você vê |
|---|---|---|
| `sql/01_setup.sql` | - | Tabelas, a máquina de estados do pedido, o gateway falso e as funções. **Leia os comentários** |
| `retry.sh` | - | Rede que perde ida/volta, backoff com jitter, erro permanente vs transitório, desistência |
| `sql/02_falha_parcial_no_banco.sql` | 1 | Checkout sem transação deixa dinheiro “sumido”. Com transação, tudo ou nada. UPDATE condicional |
| `sql/03_duplicatas_na_fila.sql` | 2 | Mensagem reentregue, inbox, duas cópias simultâneas, o erro de marcar separado, idempotência natural |
| `sql/04_falha_parcial_externa.sql` | 2 | Servidor cai entre o gateway e o banco, job de recuperação, dois jobs juntos, compensação (saga) |

```bash
./retry.sh
```

## 9. O que foi observado nesta máquina

| Lição | Cenário | Resultado |
|---|---|---|
| `retry.sh` | Sem chave, rede `volta ida ok` | 2 pagamentos, saldo 800 |
| `retry.sh` | Com chave, rede `volta ida ok` | 1 pagamento, saldo 900. 3ª tentativa: `{"status": 201, "repetida": true, "pagamento_id": 1}` |
| `retry.sh` | `402` saldo insuficiente | 1 tentativa só, sem retry |
| `retry.sh` | `503` cinco vezes | Esperas ~90, ~160, ~210, ~440ms, desistiu na 5ª |
| 02 | Sem transação | Saldo 900, estoque 0, pedido `criado` |
| 02 | Com transação | Erro no estoque, `current transaction is aborted`, `ROLLBACK`, saldo intacto |
| 02 | Repetir checkout já pago | `UPDATE 0` no pedido, `ROLLBACK`, saldo intacto |
| 03 | Sem dedup, msg 2x | 2 emails, 20 pontos |
| 03 | Com inbox, msg 2x | 1 email, 10 pontos, 2ª: `duplicada, ignorada` |
| 03 | Mesma msg em paralelo | `[B]` travou até o `COMMIT` de `[A]`, depois `duplicada, ignorada` |
| 03 | Marca antes, efeito falha | Reentrega diz `duplicada, ignorada`. Mensagem perdida |
| 04 | Queda entre gateway e T2 | Pedido `pagando`, gateway `cobrado`, estoque intacto |
| 04 | Job de recuperação | Gateway respondeu `"nova": false`, T2 concluiu. 1 cobrança, pedido `pago` |
| 04 | Dois jobs ao mesmo tempo | O segundo travou e recebeu `UPDATE 0`. Estoque baixou uma vez |
| 04 | Sem estoque após cobrar | Estorno + `cancelado`. Gateway: `pedido-2 estornado` |

---

## 10. Resumo para entrevista

1. **Timeout significa “não sei”**, não “falhou”. Por isso todo retry exige idempotência.
2. **Só repita erros transitórios** (timeout, 5xx, 429, deadlock). 4xx é permanente.
3. **Backoff exponencial + jitter + limite + prazo total**, em **uma camada só**.
4. **Não existe entrega exactly-once**, existe efeito exactly-once: at-least-once + receptor idempotente.
5. **Inbox**: ID da mensagem com `PRIMARY KEY`, na **mesma transação** do efeito. Duplicata leva ack.
6. **Mesmo banco = uma transação.** Tudo ou nada resolve a falha parcial.
7. **Passo externo = máquina de estados + chave determinística + job de recuperação + compensação.**
8. **UPDATE condicional** (`WHERE status = ...`) e trate “0 linhas”: é o seu detector de duplicata e de corrida.
9. **Estado final por último.** Estado intermediário é o que permite alguém terminar o trabalho.
10. **Banco + fila** é falha parcial também: transactional outbox (próximo checklist).

---

## 11. Exercícios

Tente prever o resultado **antes** de rodar:

1. No `retry.sh`, troque o roteiro do cenário 2 para `volta volta volta volta volta`. Quantos
   pagamentos? O cliente sabe que foi cobrado?
2. Mude `deve_repetir` para repetir **qualquer** erro, inclusive 4xx. Rode o cenário 3. O que muda para o
   servidor? E se fosse `cobrar_sem_chave` com um erro `500` que acontece **depois** do commit?
3. Na lição 04, gere a chave do gateway com `gen_random_uuid()` em vez de `'pedido-1'`. Refaça o cenário 2.
   Quantas cobranças existem no final?
4. Escreva o job de recuperação da lição 04 como **uma** query que usa `FOR UPDATE SKIP LOCKED` para pegar
   até 10 pedidos parados. Rode em dois terminais ao mesmo tempo. Cada um pega quais?
5. Na lição 04, cenário 4, troque a ordem: `cancelado` primeiro, depois o estorno, e simule a queda entre os
   dois. O que o job de recuperação encontra?
6. Crie uma query de monitoramento: quantos pedidos estão em `pagando` e qual o mais antigo. Que índice ela
   precisa numa tabela com milhões de pedidos? (Veja `postgres/indexes`.)
7. Implemente o checkout da seção 5.2 em NestJS: T1 e T2 com `dataSource.transaction`, o gateway como um
   serviço com `fetch` e timeout, e o job de recuperação com `@nestjs/schedule`.

---

## 12. Limpeza

```bash
docker compose down
```
