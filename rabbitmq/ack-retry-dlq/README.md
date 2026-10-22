# POC: RabbitMQ com acknowledgements, retries e dead-letter queue

Checklist 6 do plano de estudos (Semanas 5–6, Filas e sistemas distribuídos).

> Implementar RabbitMQ com acknowledgements, retries e dead-letter queue.

Pré-requisito: `postgres/retries-falhas-parciais` (checklist 5). Lá a fila era simulada numa tabela;
aqui é o broker de verdade. A política de retry (transitório vs permanente, backoff, limite) é a mesma,
só muda **quem** guarda a mensagem enquanto ela espera.

Stack: RabbitMQ 4.1.8 (Docker), Node 24, `amqplib` 0.10.9 (o mesmo cliente que o `@nestjs/microservices`
e o `@golevelup/nestjs-rabbitmq` usam por baixo).

---

## 1. O modelo mental em uma figura

```
 publisher                         broker                               consumidor
 ---------                         ------                               ----------
 publish  ---------------------->  exchange --(binding)--> fila
          <-- confirm (ack/nack)   |                         |
              "eu guardei"         |                         | deliver (tag N, por canal)
                                   |                         +------------------------------> handler
                                   |                         <------------- ack N  "terminei, pode apagar"
                                   |                         <------------- nack N requeue=true  "devolve"
                                   |                         <------------- nack N requeue=false "desisto"
                                   |                                   |
                                   +--- dead-letter exchange <---------+ (rejected / expired / maxlen / delivery_limit)
                                                 |
                                                 +--> DLQ
```

Existem **dois** acks, e eles respondem perguntas diferentes:

| Ack | Quem manda | Para quem | Significa |
|---|---|---|---|
| **Publisher confirm** | broker | publisher | “Recebi e guardei (ou descartei de propósito)”. Lição 06 |
| **Consumer ack** | consumidor | broker | “Processei, pode apagar”. Lições 01–05 |

Até o consumidor mandar ack, a mensagem fica **unacked**: não está mais disponível para outros, mas o
broker ainda a guarda. Se o canal ou a conexão fechar, ela volta para a fila com `redelivered=true`.
Isso é tudo o que “at-least-once” quer dizer.

---

## 2. O que o código do amqplib mostra (leitura de fonte)

`node_modules/amqplib/lib/channel_model.js`:

```js
ack(message, allUpTo) {
  this.sendImmediately(defs.BasicAck, Args.ack(message.fields.deliveryTag, allUpTo));
}
```

Três consequências que as lições comprovam:

1. **`ack` não espera resposta.** `sendImmediately` escreve o frame e retorna. O AMQP 0-9-1 não tem
   `basic.ack-ok`. Um ack errado não lança exceção no seu código: o broker **fecha o canal** depois, de
   forma assíncrona (lição 01, cenário 3).
2. **Só a `deliveryTag` vai para o broker.** O objeto `message` não carrega o canal de origem. A tag é
   um contador **por canal** que começa em 1. Ack no canal errado confirma **outra mensagem** (lição 01,
   cenário 4).
3. **O callback do `consume` não é aguardado.** Se o handler for `async`, o amqplib dispara o próximo
   sem esperar. O único limitador de concorrência é o `prefetch` (lição 02).

`node_modules/amqplib/lib/channel.js`, publisher confirms:

```js
pushConfirmCallback (cb) { this.unconfirmed.push(cb || false) }
handleConfirm (handle, f) {
  if (f.multiple) { this.unconfirmed.splice(0, tag - this.lwm + 1) ... }
```

O broker numera cada publish do canal (1, 2, 3...) e responde `basic.ack`/`basic.nack` com esse número,
às vezes com `multiple=true` (“tudo até N”). O amqplib guarda um array de callbacks e uma *low water
mark* (`lwm`). E no `close` do canal, todos os pendentes recebem `Error('channel closed')` (lição 06,
cenário 3).

---

## 3. Acknowledgements (lições 01 e 02)

### 3.1 autoAck vs ack manual

| Modo | O broker apaga a mensagem quando... | Consumidor cai no meio |
|---|---|---|
| `noAck: true` | **envia** ela pelo socket | Perdida. E todas que já estavam no buffer TCP também |
| ack manual | recebe o `ack` | Volta para a fila, `redelivered=true` |

Lição 01: com `noAck`, o consumidor caiu na 2ª de 5 mensagens e a fila ficou com **0**. Com `noAck` o
`prefetch` é ignorado, então o broker empurrou as 5 de uma vez. 4 mensagens nunca processadas, sumiram.

### 3.2 Ack errado é silencioso no código e barulhento no broker

| Erro | O que acontece |
|---|---|
| Ack duas vezes | `406 PRECONDITION_FAILED - unknown delivery tag 1`. O canal **morre**, e todas as outras mensagens unacked dele voltam para a fila |
| Ack no canal errado | Se a tag existir no outro canal, confirma a mensagem **errada**. `pedido-B` sumiu sem ser processado e `pedido-A` foi reentregue |
| Ack depois do canal fechar | `IllegalOperationError: Channel closed` no JS. A mensagem já foi reentregue para outro |

Regra prática: **ack sempre no mesmo canal que recebeu**, exatamente uma vez, e trate o evento
`error` do canal (sem listener, o Node derruba o processo com `Unhandled 'error' event`).

### 3.3 Prefetch: quantas mensagens unacked um consumidor pode segurar

| prefetch | A (chegou 20ms antes) | B | Pico em voo por consumidor | Tempo |
|---|---|---|---|---|
| 0 (ilimitado) | **20** | 0 | 20 | 52ms |
| 1 | 10 | 10 | 1 | 538ms |
| 5 | 10 | 10 | 5 | 135ms |

- Sem prefetch, o primeiro consumidor leva **tudo**. Escalar para 10 réplicas não ajuda. E se ele cair,
  as 20 voltam juntas.
- Com handler `async`, prefetch **é** a concorrência: prefetch 20 significa 20 chamadas ao banco ao mesmo
  tempo, por réplica. Dimensione pelo pool de conexões, não pelo “quanto mais rápido melhor”.
- prefetch 1 é justo e seguro, mas lento (uma ida e volta de rede por mensagem).

### 3.4 Consumidor que nunca dá ack

Uma mensagem unacked não expira por TTL. Se o handler travar (promise que nunca resolve), ela fica presa
para sempre. A proteção é o **consumer timeout**: `x-consumer-timeout` (por fila) ou `consumer_timeout`
(global, padrão 30 min). Estourou, o broker fecha o canal com `406` e a mensagem volta.

**Achado:** com `x-consumer-timeout: 2000`, o canal só fechou depois de **60004ms**. O timeout é checado
no *tick* do canal (`channel_tick_interval`, padrão 60s). O valor efetivo é “timeout + até 1 tick”. Por
isso o `docker-compose.yml` desta POC baixa o tick para 1s, e aí fechou em 2006ms.

---

## 4. Nack, reject e dead-letter (lição 03)

### 4.1 requeue=true numa mensagem que sempre falha (poison message)

| Tipo de fila | Em 1 segundo | Mensagens boas atrás dela |
|---|---|---|
| classic | veneno entregue **~6000x** | **0** processadas. Fila travada |
| quorum (4.x) | veneno entregue 21x, depois **descartada** | 3 processadas |

- Na classic queue, a mensagem devolvida volta para a **cabeça** da fila. Com prefetch 1 ela é a única
  coisa que o consumidor vê: CPU a 100%, logs explodindo, nada anda.
- Na quorum queue do RabbitMQ 4.x existe `delivery-limit` padrão **20**. Na 21ª ela é removida. Sem DLX
  configurado, isso é **perda silenciosa** (lição 05, cenário 5).

**Nunca use `requeue=true` como estratégia de retry.** Ele não tem espera, não tem limite (em classic)
e não tem contagem.

### 4.2 requeue=false

| Fila tem DLX? | Resultado |
|---|---|
| Não | Mensagem **apagada** |
| Sim | Republicada no dead-letter exchange, com o header `x-death` |

`reject(msg, false)` e `nack(msg, false, false)` fazem o mesmo para uma mensagem. `nack` aceita
`allUpTo=true`: `nack(m-3, true, false)` mandou m-1, m-2 e m-3 para a DLQ.

### 4.3 O header `x-death`

```json
"x-death": [{ "count": 1, "reason": "rejected", "queue": "l03", "exchange": "", "routing-keys": ["l03"], "time": ... }],
"x-first-death-reason": "rejected", "x-first-death-queue": "l03",
"x-last-death-reason": "rejected",  "x-last-death-queue": "l03"
```

- Uma entrada por par (fila, motivo), com `count` incrementando. A mais recente vem primeiro.
- Os outros headers (`x-tentativa`) e propriedades (`messageId`) são preservados.
- A routing key vira a `x-dead-letter-routing-key`, se configurada.

### 4.4 Os quatro motivos de dead-letter

| `reason` | Causa | Visto em |
|---|---|---|
| `rejected` | `nack`/`reject` com requeue=false | 03 cenário 4 |
| `expired` | TTL da mensagem ou da fila venceu | 03 cenário 6 |
| `maxlen` | `x-max-length` estourou e `x-overflow` é `drop-head` (padrão): a **mais velha** sai | 03 cenário 6 |
| `delivery_limit` | quorum queue, entregas acima de `x-delivery-limit` | 05 cenário 1 |

---

## 5. Retries com espera (lição 04)

O RabbitMQ não tem “entregue daqui a X ms” nativo (só via plugin `delayed-message-exchange`). O padrão é
usar uma **fila de espera sem consumidor** com TTL e DLX apontando de volta para o trabalho:

```
              falhou (transitório)
 trabalho  ----------------------->  espera.200   --TTL--> DLX = l04 / trabalho --+
    ^                                espera.400   --TTL--> ...                    |
    |                                espera.800   --TTL--> ...                    |
    +-----------------------------------------------------------------------------+
    |
    +-- falhou (permanente ou estourou) -- nack(requeue=false) --> l04.dlx --> l04.dlq
```

### 5.1 As duas abordagens, comparadas

| | **A: consumidor republica** | **B: só o broker** |
|---|---|---|
| Como | `sendToQueue(espera.N, headers x-tentativa+1)`, espera o confirm, depois `ack` | `nack(requeue=false)`. DLX da fila de trabalho **é** a espera |
| Backoff | Exponencial: uma fila por degrau (200, 400, 800ms) | Fixo: uma fila de espera só |
| Contagem | Header próprio `x-tentativa` | `x-death[queue=trabalho].count`, gerenciado pelo broker |
| Ir para a DLQ | `nack(requeue=false)` com DLX = DLQ | Precisa **republicar** na DLQ e dar ack, porque o DLX já está ocupado pela espera |
| Risco | Queda entre o publish e o ack = **mensagem duplicada** (uma na espera, uma reentregue) | Nenhum no caminho do retry (é atômico no broker) |
| Observado | `instavel` OK na tentativa 3 (+615ms). `fora-do-ar` na DLQ na 4ª (+1426ms) | `instavel` OK na volta 2 (+615ms). `fora-do-ar` na DLQ na volta 3 (+926ms) |

Recomendação: **A** quando precisar de backoff exponencial (o normal em produção), e o consumidor tem
que ser idempotente de qualquer jeito (checklist 5). **B** quando espera fixa basta e você quer o broker
fazendo tudo. Em ambos: erro **permanente** vai direto para a DLQ (`permanente` foi na tentativa 1).

### 5.2 Armadilha: uma fila de espera com TTL **por mensagem**

```
publish espera-2000ms  (expiration 2000)
publish espera-100ms   (expiration 100)
```

Resultado: as duas saíram em **~2005ms**. O RabbitMQ só verifica a expiração da mensagem **na cabeça**
da fila. A de 100ms ficou presa atrás da de 2000ms (head-of-line blocking). Por isso a abordagem A usa
**uma fila por valor de espera**, com `x-message-ttl` da fila, e não `expiration` por mensagem.

### 5.3 Armadilha: `x-first-death-reason` mente sobre o motivo final

`fora-do-ar` chegou na DLQ com `first-death=expired` e `last-death=rejected`. O primeiro “death” foi o
TTL da fila de espera, não o erro. Para alertas e dashboards use `x-last-death-reason` ou `x-death[0]`.

### 5.4 Reprocessar a DLQ

A DLQ não é lixeira, é uma **fila de trabalho manual**. Depois de corrigir o bug:

1. Ler N = tamanho atual da DLQ (não `while(get)`: uma mensagem devolvida com `nack(requeue=true)` volta
   para a cabeça e o loop nunca termina. Foi o primeiro bug desta lição).
2. Para cada uma: se o problema foi corrigido, republicar no exchange de trabalho **removendo todos os
   headers `x-*`** e dar ack. Se não, republicar no fim da DLQ.
3. Remover só `x-death` não basta: `x-first-death-*` e `x-last-death-*` continuam lá e vão confundir o
   próximo diagnóstico. A versão final filtra tudo que começa com `x-`.

---

## 6. Quorum queues e delivery-limit (lição 05)

Quorum queue é o tipo recomendado para dados que importam (replicado via Raft). Ela conta entregas.

| Cenário | Resultado |
|---|---|
| `x-delivery-limit: 3`, nack requeue=true | 4 entregas (`x-delivery-count` ausente, 1, 2, 3), depois DLQ com `reason=delivery_limit` |
| Mesmo limite, consumidor **cai** 4 vezes (canal fechado sem ack) | Igual. Queda também conta. Na 4ª, DLQ |
| DLX sem fila ligada, estratégia padrão | Mensagem **perdida**. Ligar a DLQ depois não recupera nada |
| `x-dead-letter-strategy: at-least-once` + `x-overflow: reject-publish` | Mensagem **retida** pelo broker. DLQ ligada depois: chegou |
| Sem `x-delivery-limit` e sem DLX | 21 entregas e **descartada em silêncio** (padrão 20 do 4.x) |

- `x-delivery-count` é o jeito confiável de contar falhas numa quorum queue. `redelivered` é só um
  booleano.
- Como queda conta como entrega, um consumidor que crasha por falta de memória ao processar uma mensagem
  grande vai mandá-la para a DLQ depois de N quedas, em vez de derrubar todas as réplicas para sempre.
  Isso é bom.
- **Achado:** o at-least-once não reentrega quando a rota aparece. Ele tenta de novo a cada
  `dead_letter_worker_publisher_confirm_timeout` (padrão **180s**; medido: chegou em ~179s). O compose
  baixa para 2s.

---

## 7. Publisher confirms (lição 06)

| Cenário | Confirm | O que realmente aconteceu |
|---|---|---|
| Canal comum, rota inexistente | (nenhum) `publish` retornou `true` | Descartada |
| Confirm channel, rota inexistente | **ack** | Descartada. Confirm diz “processei”, não “entreguei a uma fila” |
| Confirm + `mandatory: true`, rota inexistente | evento `return` (`NO_ROUTE`), **depois** ack | Você sabe que se perdeu, se ouvir o `return` |
| Fila cheia com `reject-publish` | `p-3`: **nack** | Recusada. O publisher pode tentar de novo |
| Exchange inexistente | `404`, canal morre | Os confirms pendentes **depois** do erro viram `channel closed`. Os anteriores, ack |

`publish()` retornar `true` só quer dizer que o buffer do socket não está cheio (backpressure local).

Custo, 2000 mensagens persistentes de 200 bytes:

| Estratégia | Tempo |
|---|---|
| `waitForConfirms` a cada mensagem | ~820ms |
| Lotes de 100 | ~35ms |
| Sem confirm | ~20ms, sem nenhuma garantia |

Confirm em lote custa quase nada. Esperar 1 a 1 é 25x mais lento. Em HTTP, onde cada request publica
uma mensagem, o normal é esperar o confirm daquela mensagem antes de responder 202 (paga-se a latência,
não o throughput, porque requests concorrentes compartilham o canal).

---

## 8. Playbook: checklist para qualquer fila nova

1. **Ack manual sempre.** `noAck` só para dados que podem ser perdidos (métricas, telemetria).
2. **Ack no mesmo canal, uma vez, depois do efeito.** Trate o evento `error` do canal.
3. **prefetch definido** e dimensionado pela capacidade do que o handler chama (pool do banco).
4. **Fila quorum** para o que importa, com `x-delivery-limit` **explícito** e DLX. Nunca confie no 20 padrão.
5. **Toda fila de trabalho tem DLX e DLQ.** E a DLQ tem alerta de tamanho > 0.
6. **Nunca `requeue=true` como retry.** Use filas de espera com TTL de fila, uma por degrau de backoff.
7. **Classifique o erro**: permanente vai direto para a DLQ, transitório entra no backoff.
8. **Consumidor idempotente** (inbox do checklist 5). Retry com republicação e queda do consumidor geram
   duplicata, não tem como evitar.
9. **Publisher confirms + `mandatory`**, com listener do `return`. Sem isso, “publiquei” não quer dizer nada.
10. **Procedimento de replay da DLQ** escrito antes do primeiro incidente, que limpa headers `x-*`.
11. **consumer timeout** acima do pior tempo de processamento legítimo, sabendo que a checagem tem a
    granularidade do `channel_tick_interval`.

---

## 9. Subindo o ambiente

Requisito: Docker e Node 22+.

```bash
cd rabbitmq/ack-retry-dlq
docker compose up -d
npm install
```

- AMQP em `localhost:5673`, painel em `http://localhost:15673` (`guest`/`guest`).
- `user: rabbitmq` no compose: nesta máquina (Docker Desktop 29.6) as imagens oficiais 3.13, 4.0 e 4.1
  quebravam no boot com `Error when reading /var/lib/rabbitmq/.erlang.cookie: eacces` quando o entrypoint
  troca de root para `rabbitmq` via `gosu`. Rodar direto como `rabbitmq` resolve.
- `channel_tick_interval 1000` e `dead_letter_worker_publisher_confirm_timeout 2000`: valores baixos só
  para as lições 02 e 05 rodarem em segundos. Em produção ficam no padrão (60s e 180s).

## 10. As lições (rode na ordem)

| Arquivo | O que você vê |
|---|---|
| `lib.js` | Conexão, limpeza da topologia, publish com confirm, contagem e leitura de filas |
| `01_ack.js` | Queda do consumidor (processo filho com `process.exit`) com autoAck e ack manual, ack duplo, ack no canal errado |
| `02_prefetch_timeout.js` | Distribuição entre consumidores por prefetch, concorrência de handler async, consumer timeout |
| `03_nack_dlq.js` | Poison message em classic vs quorum, requeue=false com e sem DLX, `x-death`, `multiple`, TTL e max-length |
| `04_retry_backoff.js` | Retry com backoff exponencial (A) vs espera fixa pelo broker (B), TTL por mensagem, replay da DLQ |
| `05_quorum_delivery_limit.js` | `x-delivery-limit`, queda conta como entrega, at-most-once vs at-least-once, limite padrão 20 |
| `06_publisher_confirms.js` | Rota inexistente, `mandatory`, fila cheia, exchange inexistente, custo de confirm |

```bash
node 01_ack.js
```

Cada lição recria a própria topologia (`l01`, `l02`...), então pode ser rodada de novo a qualquer hora.

## 11. O que foi observado nesta máquina

| Lição | Cenário | Resultado |
|---|---|---|
| 01 | autoAck, cai na 2ª de 5 | Fila com 0. 4 mensagens perdidas |
| 01 | ack manual, cai na 2ª de 5 | Fila com 4. `msg-2 redelivered=true` |
| 01 | Ack duplo | `406 PRECONDITION_FAILED - unknown delivery tag 1`. `msg-2` (unacked no mesmo canal) voltou |
| 01 | Ack no canal errado | `pedido-B` sumiu sem processar, `pedido-A` reentregue |
| 02 | Sem prefetch | A: 20, B: 0, 20 handlers em paralelo |
| 02 | prefetch 1 / 5 | 10 / 10, pico em voo 1 / 5, 538ms / 135ms |
| 02 | `x-consumer-timeout` 2000 | Tick padrão: fechou em 60004ms. Tick 1s: 2006ms. Mensagem voltou para a fila |
| 03 | Poison, classic, requeue=true | 6034 entregas em 1s, 0 boas processadas |
| 03 | Poison, quorum, requeue=true | 21 entregas, descartada, 3 boas processadas |
| 03 | requeue=false sem DLX | Apagada |
| 03 | requeue=false com DLX | DLQ, `x-death` com `reason=rejected`, headers e `messageId` preservados |
| 03 | TTL 100ms + max-length 2, 3 msgs | `velha: maxlen`, `meio: expired`, `nova: expired` |
| 04 | A, backoff 200/400/800 | `instavel` OK em +615ms. `fora-do-ar` DLQ em +1426ms. `permanente` DLQ na 1ª |
| 04 | B, espera fixa 300ms | `instavel` OK em +615ms. `fora-do-ar` DLQ em +926ms, `x-death` com expired:3 e rejected:3 |
| 04 | TTL por mensagem 2000 e 100 | As duas saíram em ~2005ms |
| 04 | Replay da DLQ | `fora-do-ar` voltou com headers `{"x-reprocessada": true}`, `permanente` ficou |
| 05 | delivery-limit 3 | 4 entregas, DLQ com `reason=delivery_limit` |
| 05 | 4 quedas com limite 3 | DLQ = 1. Queda conta |
| 05 | DLX sem rota, at-most-once | Perdida |
| 05 | DLX sem rota, at-least-once | Retida. Chegou 2068ms depois de ligar a DLQ (179s com o timeout padrão) |
| 05 | Sem limite explícito | 21 entregas, descartada |
| 06 | Rota inexistente | ack sem mandatory. `return NO_ROUTE` + ack com mandatory |
| 06 | Fila cheia `reject-publish` | `p-3: nack` |
| 06 | Exchange inexistente | `404`, confirms seguintes: `channel closed` |
| 06 | 2000 msgs | 1 a 1: ~820ms, lote: ~35ms, sem confirm: ~20ms |

---

## 12. Resumo para entrevista

1. **Dois acks**: publisher confirm (broker guardou) e consumer ack (consumidor processou). Sem os dois
   não existe at-least-once.
2. **autoAck = at-most-once.** O broker apaga ao enviar. Consumidor cai, mensagem perdida.
3. **Delivery tag é por canal.** Ack no canal errado confirma outra mensagem. Ack é fire-and-forget: erro
   chega como fechamento do canal.
4. **Prefetch é concorrência e é distribuição.** Sem ele, um consumidor leva tudo.
5. **`requeue=true` não é retry.** Em classic queue vira loop quente que trava a fila.
6. **Retry com espera = fila sem consumidor com TTL + DLX de volta.** Uma fila por degrau, nunca TTL por
   mensagem (head-of-line blocking).
7. **Erro permanente vai direto para a DLQ.** Só transitório entra no backoff.
8. **Quorum queue + `x-delivery-limit` explícito + DLX.** O padrão do 4.x descarta em silêncio após 20.
   Use at-least-once dead-lettering se a DLQ não pode perder nada.
9. **Confirm não significa roteada.** Use `mandatory` e trate o `return`.
10. **DLQ precisa de alerta e de procedimento de replay**, e o consumidor precisa ser idempotente porque
    retry e queda geram duplicata (checklist 7: outbox e simulação de queda).

---

## 13. Exercícios

Tente prever o resultado **antes** de rodar:

1. Na lição 04 abordagem A, mate o processo (`process.exit`) entre o `sendToQueue` da espera e o `ack`.
   Quantas cópias de `fora-do-ar` existem depois? Como a inbox do checklist 5 resolve?
2. Na abordagem A, inverta: `ack` primeiro, depois publicar na espera, e caia entre os dois. O que se perde?
3. Troque o veneno da lição 03 cenário 1 para prefetch 10 com 3 consumidores. A fila destrava?
4. Lição 05 cenário 2 com classic queue: `x-delivery-count` existe? Como você contaria quedas?
5. Implemente a abordagem A com o plugin `rabbitmq_delayed_message_exchange` e compare: o que acontece
   com mensagens agendadas se o nó reiniciar?
6. Faça um consumidor que respeita `Retry-After` de um `429`: o tempo de espera vem da resposta, não de
   uma tabela fixa. Qual das duas abordagens comporta isso?
7. Mova a lição 04 para NestJS com `@golevelup/nestjs-rabbitmq`. Leia no `node_modules` como ele decide
   entre `ack`, `nack` e `requeue` quando o handler lança exceção, e qual é o padrão.
8. Reescreva o `04_retry_backoff.js` do zero, sem olhar, até sair mais simples que este.

---

## 14. Limpeza

```bash
docker compose down
```
