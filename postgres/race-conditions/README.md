# POC: Requisições concorrentes e condições de corrida

Checklist 4 do plano de estudos (Semanas 3–4, Concorrência e consistência).

Objetivo: **ver** uma condição de corrida acontecer com 30 requisições simultâneas, entender **por que** ela
acontece, e corrigir de **quatro jeitos diferentes**, sabendo quando usar cada um.

---

## 1. Os conceitos antes da prática

### O que é uma condição de corrida (race condition)?

É quando o resultado de um programa **depende da ordem** em que coisas simultâneas acontecem. Se a ordem
"azarada" acontece, o resultado fica errado.

Analogia: você e seu colega olham a geladeira do escritório ao mesmo tempo, os dois veem "1 leite", os dois
pensam "vou comprar mais um quando acabar", os dois pegam o último leite... só que só existe um. Cada um tomou
uma decisão certa **com a informação que tinha**, mas a informação ficou velha no meio do caminho.

### Por que isso acontece num backend?

Seu servidor NestJS não atende uma requisição por vez. Ele atende **várias ao mesmo tempo** (e você
provavelmente tem mais de uma instância rodando atrás de um load balancer). Todas elas leem e escrevem no
**mesmo banco**, nas **mesmas linhas**.

```
 30 usuarios clicam "Comprar" as 10:00:00
        |  |  |  |  |  ... |
        v  v  v  v  v      v
   [ API 1 ]  [ API 2 ]  [ API 3 ]      <- varias instancias, varias requisicoes cada
        \        |        /
         \       |       /
          [  PostgreSQL  ]              <- todas mexem na MESMA linha: eventos.id = 1
```

### O padrão do bug: ler → decidir → escrever

Quase toda condição de corrida em backend tem esse formato:

```ts
const evento = await repo.findOne(1)          // 1. LER        disponiveis = 10
if (evento.disponiveis <= 0) throw ...        // 2. DECIDIR    "tem ingresso"
evento.disponiveis -= 1                       //               calcula 9 na memoria
await repo.save(evento)                       // 3. ESCREVER   grava 9
```

Cada linha está correta. O problema é o **intervalo** entre o passo 1 e o passo 3. Durante esse intervalo, o
valor lido pode ter mudado no banco, e o código continua decidindo e escrevendo com o valor velho.

### Os dois bugs clássicos

**1. Lost update (atualização perdida)**: duas requisições leem `10`, as duas calculam `9`, as duas gravam `9`.
Duas vendas, estoque baixou só um.

```
Ana                              Bruno
le disponiveis = 10
                                 le disponiveis = 10
grava 9 (vendeu)
                                 grava 9 (vendeu)       <- apagou a escrita da Ana
Resultado: 2 vendas, estoque 9  (deveria ser 8)
```

**2. Check-then-act (verificar e depois agir)**: o cálculo é feito no banco (`disponiveis - 1`), então
nenhuma escrita se perde. Mas a **verificação** "tem ingresso?" foi feita antes, com o valor velho.

```
Ultimo ingresso. disponiveis = 1
Ana                              Bruno
le 1 -> "tem!"
                                 le 1 -> "tem!"
disponiveis - 1  -> 0
                                 disponiveis - 1  -> -1    <- vendeu o que nao existia
```

### As quatro correções

| Correção | Ideia em uma frase | Analogia |
|---|---|---|
| **UPDATE atômico** | Coloca a regra dentro do próprio `UPDATE ... WHERE disponiveis > 0`. Verificar e escrever viram um passo só | Em vez de olhar a geladeira e depois pegar, você só "tenta pegar"; se não tem, a mão volta vazia |
| **Lock pessimista** (`SELECT ... FOR UPDATE`) | Trava a linha **antes** de ler. Os outros esperam na fila | A chave do banheiro: um por vez |
| **Lock otimista** (coluna `versao`) | Não trava nada. Na hora de gravar confere se a versão mudou; se mudou, tenta de novo | Editar um Google Doc e receber "alguém alterou este documento, recarregue" |
| **Isolamento `SERIALIZABLE`** | O banco detecta sozinho que houve corrida e aborta uma das transações; o cliente tenta de novo | Um juiz que anula a jogada e manda repetir |

---

## 2. Subindo o ambiente

Requisito: Docker.

```bash
cd postgres/race-conditions
docker compose up -d
docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql
```

Postgres 16 na porta `5436`, banco `shows`, usuário/senha `postgres`/`postgres`.

---

## 3. As lições (rode na ordem)

| Arquivo | Como rodar | O que você aprende |
|---|---|---|
| `sql/01_setup.sql` | `psql -f` | Cria a bilheteria e as **6 versões** da compra. **Leia os comentários de cada função**, é o coração da POC. |
| `corrida.sh` | `./corrida.sh` | Dispara **30 compradores em paralelo** para 10 ingressos contra cada versão e mostra o placar. |
| `sql/02_passo_a_passo.sql` | 2 terminais | A corrida em câmera lenta. Você é a Ana e o Bruno, e controla a ordem de cada passo. Lost update, `FOR UPDATE`, `UPDATE ... WHERE` e `SERIALIZABLE`. |

Para o passo a passo, abra dois terminais lado a lado, cada um com:

```bash
docker exec -it pg-race psql -U postgres -d shows
```

> Não rode o `02` com `\i`. Copie e cole um passo de cada vez, no terminal indicado (`-- [A] passo 1:`).
> Se algo der errado, `ROLLBACK;` nos dois terminais e rode o `01_setup.sql` de novo.

### Como o `corrida.sh` simula requisições concorrentes

```bash
for n in $(seq 30); do
    comprador "$funcao" "$n" &      # o "&" roda em segundo plano: os 30 saem juntos
done
wait                                 # espera todos terminarem
```

Cada comprador abre a **sua própria conexão** com o banco (igual a 30 requisições HTTP diferentes, cada uma
pegando uma conexão do pool). Para as versões 5 e 6, se a resposta for `conflito` ou erro de serialização,
o comprador **tenta de novo** (até 20 vezes), como uma aplicação real faria.

---

## 4. O que foi observado nesta máquina

`./corrida.sh` (30 compradores em paralelo, 10 ingressos):

| Versão | Respostas | Vendas | Estoque final | Retries | Tempo | Correto? |
|---|---|---|---|---|---|---|
| 1. `comprar_ingenuo` | 30 vendido | **30** | **8** | 0 | 1s | Não. Lost update: 30 vendas e o estoque baixou só 2 |
| 2. `comprar_meio_certo` | 30 vendido | **30** | **-20** | 0 | 0s | Não. Check-then-act: a conta "fecha" (30 - 20 = 10), mas vendeu 20 ingressos que não existiam |
| 3. `comprar_atomico` | 10 vendido, 20 esgotado | 10 | 0 | 0 | **0s** | Sim |
| 4. `comprar_for_update` | 10 vendido, 20 esgotado | 10 | 0 | 0 | **2s** | Sim, mas todos esperam em fila |
| 5. `comprar_otimista` | 10 vendido, 20 esgotado | 10 | 0 | **178** | 2s | Sim, com muitos retries |
| 6. `comprar_ingenuo` em `SERIALIZABLE` | 10 vendido, 20 esgotado | 10 | 0 | **199** | 3s | Sim, com muitos retries |

O número exato das versões 1, 5 e 6 muda a cada execução. **Isso é uma característica de race condition**:
o resultado depende da ordem em que as coisas acontecem, e a ordem muda. É por isso que esses bugs passam nos
testes e aparecem em produção.

### O que cada número ensina

- **Versão 1 vs 2**: corrigir só o lost update (calcular no banco) **não basta**. O bug só mudou de forma:
  em vez de "perder" escritas, o estoque fica negativo.
- **Versão 3 vs 4**: as duas estão certas, mas a 4 é mais lenta. No `FOR UPDATE` o lock é pego **antes** do
  `pg_sleep` (o "processamento"), então os 30 passam pelo trecho lento **um de cada vez**: 10 × 0,1s, e mais
  os que entram só para ver que esgotou. Na 3, o trabalho lento roda em paralelo e o lock dura só o `UPDATE`.
  **Regra: segure o lock pelo menor tempo possível.**
- **Versões 5 e 6**: corretas, mas com ~200 retries para vender 10 ingressos. Com 30 pessoas disputando a
  **mesma linha**, quase toda tentativa colide. Otimista e `SERIALIZABLE` são ótimos quando conflito é
  **raro**, e ruins quando é a regra (como numa abertura de vendas).

---

## 5. Qual correção escolher?

```
A regra cabe num unico UPDATE ... WHERE ?
 |
 +-- sim --> UPDATE atomico (versao 3). Simples, rapido, sem retry. Use sempre que der.
 |
 +-- nao (logica complexa, varias tabelas, chamadas entre leitura e escrita)
      |
      +-- muita disputa pela mesma linha? (estoque, saldo, fila de jobs)
      |     --> SELECT ... FOR UPDATE (versao 4), com transacao CURTA
      |
      +-- pouca disputa, ou a "leitura" dura muito? (usuario editando um formulario)
      |     --> lock otimista com coluna versao (versao 5) + retry
      |
      +-- muitas regras espalhadas, dificil enxergar todas as corridas?
            --> SERIALIZABLE (versao 6) + retry generico para o erro 40001
```

| | Atômico | Pessimista | Otimista | Serializable |
|---|---|---|---|---|
| Precisa de retry no cliente | Não | Não | **Sim** | **Sim** |
| Bloqueia outras requisições | Só durante o `UPDATE` | Durante a transação inteira | Não | Não (aborta depois) |
| Bom com muita disputa | Sim | Sim | Não | Não |
| Muda o código da regra | Sim, a regra vai pro SQL | Pouco (`FOR UPDATE`) | Sim (coluna + `WHERE versao`) | **Não** |
| No TypeORM | `update().where('disponiveis > 0')` + `affected` | `setLock('pessimistic_write')` | `@VersionColumn` | `dataSource.transaction('SERIALIZABLE', ...)` |

### Armadilhas que aparecem em entrevista

- **Lock na aplicação não funciona com várias instâncias.** Um `mutex` em memória no Node protege só aquele
  processo. Com 3 pods, são 3 mutexes diferentes. O árbitro tem que ser compartilhado: o banco (ou Redis).
- **`FOR UPDATE` só protege se todo mundo usar.** Um `SELECT` normal não espera o lock (cenário 2 do `02`).
- **Nunca segure lock chamando API externa.** Se o gateway de pagamento demorar 5s, a fila inteira espera 5s.
- **Retry precisa de limite e backoff.** Sem limite, um conflito permanente vira loop infinito. Sem espera
  entre tentativas, os 30 colidem de novo no mesmo instante.
- **Retry refaz a transação inteira**, desde o primeiro `SELECT`. Repetir só o `UPDATE` com os dados velhos
  traz o bug de volta.
- **Testes unitários não pegam race condition.** Eles rodam uma coisa por vez. Você precisa de um teste que
  dispare requisições em paralelo, como o `corrida.sh`.

---

## 6. Resumo para levar para entrevista

1. **Race condition** = o resultado depende da ordem de eventos simultâneos. Aparece em produção, não no teste.
2. O formato clássico é **ler → decidir → escrever** com um intervalo no meio.
3. **Lost update**: calcular o novo valor fora do banco com um dado velho. Correção mínima: `SET x = x - 1`.
4. **Check-then-act**: decidir com um dado velho. Correção: a regra no `WHERE` do `UPDATE` e conferir as linhas afetadas.
5. **Pessimista** (`FOR UPDATE`): trava antes de ler, todos em fila. Bom com muita disputa. Transação curta.
6. **Otimista** (`versao`): não trava, detecta na escrita e faz retry. Bom com pouca disputa.
7. **`SERIALIZABLE`**: o banco detecta e aborta (`40001`). Retry genérico, sem mudar a regra.
8. O **árbitro** da concorrência tem que ser algo **compartilhado** entre as instâncias: normalmente o banco.
9. Defesa em profundidade: uma `CHECK (disponiveis >= 0)` no banco transforma um bug silencioso em um erro barulhento.

---

## 7. Exercícios para fixar

Tente prever o resultado **antes** de rodar:

1. Adicione `ALTER TABLE eventos ADD CHECK (disponiveis >= 0);` no setup e rode o `corrida.sh`. O que acontece
   com a versão 2? E com a versão 1? Por que a `CHECK` não salva a versão 1?
2. Na versão 4, mova o `pg_sleep(0.1)` para **antes** do `SELECT ... FOR UPDATE`. O tempo cai? Por quê?
3. Na versão 5, adicione um backoff: no `corrida.sh`, faça o comprador esperar um tempo aleatório entre
   tentativas (`sleep 0.$((RANDOM % 5))`). O número de retries cai?
4. Rode a versão 2 (`comprar_meio_certo`) em `SERIALIZABLE`. Ela fica correta? Use
   `rodar "..." comprar_meio_certo serializable`.
5. Mude `COMPRADORES=30` para `COMPRADORES=11` e `INGRESSOS=10`. Quantos retries as versões 5 e 6 fazem agora?
   O que isso diz sobre quando usar lock otimista?
6. **Write skew** (o bug que só o `SERIALIZABLE` pega): crie uma tabela `plantao (medico, de_plantao bool)` com
   2 médicos de plantão e a regra "pelo menos 1 tem que ficar". Em dois terminais, cada médico verifica
   `count(*) >= 2` e sai do plantão. Em `READ COMMITTED` os dois saem. `FOR UPDATE` resolve? E `SERIALIZABLE`?
7. Implemente o endpoint `POST /eventos/:id/comprar` em NestJS com a versão 3 e teste com
   `npx autocannon -c 30 -a 30 -m POST http://localhost:3000/eventos/1/comprar`.

---

## 8. Limpeza

```bash
docker compose down
```
