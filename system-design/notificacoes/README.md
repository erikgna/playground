# System Design: plataforma de notificações

Checklist de System Design do plano de estudos.

> Projetar um sistema de notificações ou processamento de tarefas. Definir APIs, limites de serviços,
> modelo de dados e fluxo de eventos. Escrever um ADR justificando as decisões e alternativas descartadas.

As decisões estão justificadas em [`ADR-001-pipeline-de-entrega.md`](ADR-001-pipeline-de-entrega.md).

Este design reaproveita o que já foi provado nas POCs anteriores, em vez de reinventar:

| Peça usada aqui | POC que provou |
|---|---|
| Chave de idempotência com `UNIQUE` | `postgres/idempotency` |
| "Timeout é não sei", retry só com idempotência | `postgres/retries-falhas-parciais` |
| Outbox + relay com `FOR UPDATE SKIP LOCKED` | `postgres/transactional-outbox` |
| ack manual, prefetch, retry com TTL, DLQ, quorum `delivery-limit`, publisher confirms | `rabbitmq/ack-retry-dlq` |

---

## 1. Problema e contexto

Vários produtos internos (auth, pagamentos, jogos, marketing) precisam avisar usuários por e-mail, push,
SMS e caixa de entrada no app. Hoje cada produto chama o provedor direto (SES, FCM, Twilio) de dentro
do request HTTP. Consequências observadas: quando o provedor fica lento, o request do produto fica
lento junto; quando o provedor falha, a mensagem se perde sem registro; quando o produto faz retry,
o usuário recebe a mesma mensagem duas vezes; não existe lugar único que respeite as preferências do
usuário (opt-out, horário de silêncio) nem que responda "essa mensagem chegou?". Campanhas de marketing
com milhões de destinatários disputam a mesma cota do provedor que o código de login (OTP), que precisa
chegar em segundos.

---

## 2. Objetivos

- **Desacoplamento de latência:** `POST /v1/notifications` responde em < 100 ms p99, independente do provedor.
- **Nenhuma perda:** 100% das notificações aceitas (HTTP 202) terminam em um estado final registrado
  (`delivered`, `sent`, `failed`, `skipped`, `bounced`), verificado por reconciliação diária.
- **Sem duplicata do nosso lado:** retry do cliente com a mesma `Idempotency-Key` nunca cria uma segunda
  notificação; reentrega no broker nunca gera segunda chamada ao provedor para a mesma tentativa
  confirmada. Meta: duplicatas visíveis ao usuário < 0,01%.
- **Prioridade:** notificações `transactional` (OTP, recibo) chegam ao provedor em < 5 s p95, mesmo com
  uma campanha de 1 M de destinatários em andamento.
- **Vazão:** 1.000 entregas/s sustentadas, picos de 5.000/s por 10 min, escalando só os workers.
- **Preferências:** opt-out por canal e categoria, e horário de silêncio por fuso, aplicados em 100% dos
  envios não transacionais.
- **Rastreabilidade:** `GET /v1/notifications/{id}` mostra o estado de cada entrega e cada tentativa.
- **Disponibilidade:** API de ingestão 99,9% mensal; pipeline de entrega 99,5%.

---

## 3. Não objetivos

- **Exactly-once com o provedor.** Impossível: SES/FCM/Twilio não participam da nossa transação. O que
  garantimos é at-least-once + idempotência do nosso lado e chave de dedupe enviada ao provedor quando ele
  aceita.
- **Ordem global entre notificações.** Duas notificações para o mesmo usuário podem chegar fora de ordem.
  Nenhum caso de uso atual depende disso, e garantir ordem custaria paralelismo (ver ADR).
- **Editor visual de templates e ferramenta de campanha.** O serviço recebe a lista de destinatários
  pronta; segmentação é responsabilidade do produto de marketing.
- **Analytics de abertura e clique.** Eventos de abertura vão para o pipeline de analytics existente;
  aqui guardamos só estado de entrega.
- **Multi-região ativa-ativa.** Uma região com Multi-AZ atende a meta de 99,9%. Ativa-ativa duplica custo
  e complexidade de consistência sem demanda.
- **Chat/tempo real bidirecional.** Inbox no app é leitura por polling/SSE; não é mensageria entre usuários.
- **Ser provedor de e-mail.** Não operamos SMTP próprio; reputação de IP é problema do SES.

---

## 4. Princípios

- **Postgres é a fonte da verdade, o broker é transporte.** Se o RabbitMQ perder tudo, o estado pode ser
  reconstruído a partir do banco (outbox + deliveries pendentes).
- **Toda escrita que gera evento usa outbox.** Nunca dual write.
- **At-least-once em todo salto, idempotência em todo consumidor.** Cada consumidor assume que a mensagem
  pode chegar 2+ vezes.
- **Timeout é "não sei".** Uma chamada ao provedor que deu timeout não é tratada como falha nem como
  sucesso: é reenviada com a mesma chave de dedupe.
- **Isolamento por classe de tráfego.** Transacional e marketing nunca compartilham fila nem cota.
- **Backpressure explícito.** Limites de vazão são configurados (prefetch, consumidores, token bucket),
  nunca descobertos pelo 429 do provedor.
- **Contratos versionados.** API em `/v1`, eventos com `schema_version`; mudança incompatível = nova versão.
- **Observável por padrão.** Todo estado de entrega tem timestamp; todo log carrega `notification_id`,
  `delivery_id` e `trace_id`.
- **Simplicidade antes de escala.** Três deployables e um banco. Separar mais só quando uma métrica pedir.

---

## 5. Diagramas

### 5.1 Arquitetura geral

```mermaid
flowchart LR
    P[Produtos internos] -->|POST /v1/notifications| API[notification-api]
    U[App do usuário] -->|GET /v1/inbox, PUT /v1/preferences| API
    API -->|tx: notification + outbox| PG[(PostgreSQL)]

    subgraph dispatcher
      RELAY[outbox relay]
      ROUTER[router]
      SCHED[scheduler]
    end

    PG --> RELAY
    RELAY -->|notification.requested| MQ{{RabbitMQ}}
    MQ --> ROUTER
    ROUTER -->|tx: deliveries + outbox| PG
    SCHED -->|scheduled_at <= now| PG
    RELAY -->|delivery.created| MQ

    subgraph channel-workers
      WE[email worker]
      WP[push worker]
      WS[sms worker]
      WI[inapp worker]
    end

    MQ --> WE & WP & WS & WI
    WE --> SES[AWS SES]
    WP --> FCM[FCM / APNs]
    WS --> TW[Twilio]
    WI --> PG
    WE & WP & WS -->|attempts, status| PG

    SES & TW -->|webhooks| API
```

### 5.2 Implantação

```mermaid
flowchart TB
    subgraph AWS us-east-1
      ALB[ALB]
      subgraph EKS Multi-AZ
        A[notification-api<br/>3..10 pods HPA CPU]
        D[dispatcher<br/>2..6 pods]
        W1[email-worker<br/>2..30 pods HPA fila]
        W2[push-worker<br/>2..20 pods]
        W3[sms-worker<br/>1..5 pods]
        W4[inapp-worker<br/>2..6 pods]
      end
      RDS[(RDS PostgreSQL 16<br/>Multi-AZ + 1 réplica leitura)]
      MQ[Amazon MQ RabbitMQ 4<br/>cluster 3 nós, quorum queues]
      SM[Secrets Manager]
    end
    ALB --> A
    A & D & W1 & W2 & W3 & W4 --> RDS
    A & D & W1 & W2 & W3 & W4 --> MQ
    W1 --> SES[SES]
    W2 --> FCM[FCM/APNs]
    W3 --> TW[Twilio]
    A & W1 & W2 & W3 --> SM
```

O HPA dos workers escala pela profundidade da fila (métrica `rabbitmq_queue_messages_ready` via KEDA),
não por CPU: worker de notificação é I/O-bound.

### 5.3 Casos de uso

```mermaid
flowchart LR
    Prod((Produto interno))
    User((Usuário final))
    Ops((Operador))
    Prov((Provedor))

    Prod --> UC1[Enviar notificação]
    Prod --> UC2[Agendar notificação]
    Prod --> UC3[Enviar lote / campanha]
    Prod --> UC4[Consultar status]
    Prod --> UC5[Gerenciar templates]
    User --> UC6[Ler inbox / marcar lida]
    User --> UC7[Gerenciar preferências]
    User --> UC8[Descadastrar por link]
    Ops --> UC9[Reprocessar DLQ]
    Ops --> UC10[Cancelar campanha]
    Prov --> UC11[Reportar entrega / bounce]
```

---

## 6. Trade-offs

### Lista de decisões

1. Três deployables (api, dispatcher, channel-workers) em vez de microsserviço por domínio.
2. Postgres + outbox + RabbitMQ em vez de Kafka, SQS/SNS ou fila só no Postgres.
3. Fan-out em duas etapas (notification → deliveries) em vez de o produto mandar uma requisição por canal.
4. Filas separadas por canal × prioridade.
5. Retry com filas de espera por TTL + DLQ em vez de retry em memória.
6. Agendamento por polling no Postgres em vez de plugin de mensagens atrasadas.
7. Sem garantia de ordem.

### Análise

```
Decisão 1: 3 deployables, 1 banco  vs  microsserviço por domínio (templates, preferências, entrega, inbox)
PROS (+)
  * Uma transação cobre notification + deliveries + outbox; sem saga entre serviços.
  * Escala onde importa: workers escalam por canal, API por request.
  * Um time pequeno opera; um pipeline de deploy por deployable.
CONS (-)
  * API, dispatcher e workers compartilham schema: mudança de tabela exige deploy coordenado
    (mitigado por migrations expand/contract, seção 8).
  * Um banco é ponto único de capacidade; vazão de escrita limitada ao RDS primário.
```

```
Decisão 2: Postgres + outbox + RabbitMQ  vs  Kafka  vs  SQS/SNS  vs  só Postgres (SKIP LOCKED)
PROS (+)
  * Outbox elimina dual write; RabbitMQ dá ack por mensagem, DLQ, TTL e prefetch prontos.
  * Fila por canal/prioridade é barata no RabbitMQ; em Kafka exigiria tópicos e consumer groups extras.
  * Stack já conhecida e testada nas POCs.
CONS (-)
  * Dois sistemas para operar (RDS + Amazon MQ).
  * Sem replay de histórico como no Kafka; replay vem da tabela deliveries.
  * Relay adiciona latência (~50–200 ms com LISTEN/NOTIFY + polling de segurança).
```

```
Decisão 3: notification → N deliveries
PROS (+)
  * Produto envia uma intenção ("avise o usuário X sobre recibo"); canais, preferências e template são
    resolvidos em um lugar.
  * Cada delivery tem ciclo de vida próprio: e-mail pode falhar sem afetar o push.
CONS (-)
  * Mais uma etapa assíncrona antes do envio.
  * Tabela deliveries cresce N vezes mais rápido que notifications (exige particionamento).
```

```
Decisão 4: filas por canal × prioridade (ex.: delivery.email.transactional, delivery.email.bulk)
PROS (+)
  * OTP não espera atrás de campanha: consumidores dedicados por fila.
  * Cota do provedor dividida por classe (token bucket por fila).
CONS (-)
  * 4 canais × 2 prioridades = 8 filas + 8 DLQs + 4 filas de retry para operar e monitorar.
  * Capacidade ociosa: consumidores transacionais ficam parados quando não há tráfego.
```

```
Decisão 5: retry via fila de espera com TTL + dead-letter de volta  vs  retry em memória (setTimeout)
PROS (+)
  * Worker não segura mensagem nem prefetch durante o backoff.
  * Pod reiniciado não perde a contagem de tentativas (fica no header/tabela).
CONS (-)
  * TTL por fila = degraus fixos de backoff (10 s, 1 min, 10 min); sem jitter fino por mensagem.
  * Mais filas e bindings.
```

```
Decisão 6: agendamento por polling (scheduled_at <= now() FOR UPDATE SKIP LOCKED)  vs  delayed plugin
PROS (+)
  * Agendamento cancelável e editável (é só uma linha); visível em SQL.
  * Sobrevive a perda total do broker.
CONS (-)
  * Precisão de ~1 s (intervalo do poll), suficiente para notificações.
  * Carga constante de query no banco (índice parcial em scheduled_at resolve).
```

```
Decisão 7: sem ordem garantida
PROS (+)
  * Consumidores competem livremente; escala horizontal sem partição por usuário.
CONS (-)
  * "Pedido enviado" pode chegar antes de "Pedido confirmado". Mitigação: o produto que precisa de
    ordem agenda com scheduled_at ou embute a sequência no conteúdo.
```

---

## 7. Design por componente

### 7.A notification-api

#### 7.A.1 Diagrama de classes

```mermaid
classDiagram
    class NotificationsController {
      +create(dto, idempotencyKey, tenant) NotificationAccepted
      +get(id, tenant) NotificationView
      +cancel(id, tenant) void
    }
    class NotificationService {
      -db: Pool
      +accept(cmd: AcceptCommand) Notification
      +cancel(id, tenantId) void
    }
    class PreferencesController {
      +get(userId) Preferences
      +put(userId, dto) Preferences
      +unsubscribe(token) void
    }
    class InboxController {
      +list(userId, cursor, limit) InboxPage
      +markRead(userId, ids) void
    }
    class TemplatesController {
      +create(dto) TemplateVersion
      +publish(templateId, version) void
    }
    class ProviderWebhookController {
      +ses(payload, signature) void
      +twilio(payload, signature) void
    }
    class RateLimiter {
      -buckets: Map~tenantId, TokenBucket~
      +tryTake(tenantId, priority) bool
    }
    NotificationsController --> NotificationService
    NotificationsController --> RateLimiter
    NotificationService --> OutboxWriter
    class OutboxWriter {
      +append(tx, eventType, aggregateId, payload) void
    }
```

#### 7.A.2 Contrato

Autenticação: produtos internos usam token de serviço (JWT `client_credentials`, claim `tenant_id`);
usuário final usa o JWT da sessão do app.

| Operação | Entrada | Saída | Erros |
|---|---|---|---|
| `POST /v1/notifications` | header `Idempotency-Key` (obrigatório); body abaixo | `202 { id, status: "accepted" \| "scheduled" }` | `400` schema, `404` template, `409` mesma chave com payload diferente, `429` cota |
| `GET /v1/notifications/{id}` | — | notificação + deliveries + attempts | `404` |
| `POST /v1/notifications/{id}/cancel` | — | `200 { status: "canceled", canceled_deliveries }` | `409` já finalizada |
| `POST /v1/notifications:batch` | até 1.000 destinatários, `Idempotency-Key` | `202 { batch_id, accepted }` | idem |
| `GET /v1/inbox?cursor=&limit=` | JWT do usuário | `{ items[], next_cursor }` | — |
| `POST /v1/inbox/read` | `{ ids[] }` | `204` | — |
| `GET/PUT /v1/preferences` | `{ channels: { email: { marketing: false } }, quiet_hours: { start, end, tz } }` | preferências | `400` |
| `GET /v1/unsubscribe?token=` | token HMAC assinado | página de confirmação | `400` token inválido |
| `POST /v1/templates` | `{ key, channel, locale, subject, body }` | `201 { template_id, version }` | `409` |
| `POST /internal/webhooks/{provider}` | payload do provedor + assinatura | `200` | `401` assinatura |

Corpo de `POST /v1/notifications`:

```json
{
  "recipient": { "user_id": "u_123" },
  "template_key": "payment.receipt",
  "category": "billing",
  "priority": "transactional",
  "channels": ["email", "push"],
  "data": { "amount": "10.00", "currency": "USD" },
  "scheduled_at": null,
  "expires_at": "2026-10-22T18:00:00Z"
}
```

`channels` é uma lista de candidatos; o router remove os que o usuário desativou. `expires_at` evita
entregar OTP vencido depois de uma fila longa.

Semântica da idempotência (igual a `postgres/idempotency`): `(tenant_id, idempotency_key)` é `UNIQUE`;
o hash do corpo é guardado; repetição com mesmo hash devolve a resposta original com `200` e
`Idempotent-Replayed: true`; mesmo key com hash diferente devolve `409`.

Eventos (publicados via outbox, exchange `notifications` tipo topic):

| Evento | Routing key | Payload principal | Consumidor |
|---|---|---|---|
| `notification.requested` | `notification.requested` | `notification_id`, `schema_version` | router |
| `delivery.created` | `delivery.{channel}.{priority}` | `delivery_id`, `channel`, `attempt` | channel worker |
| `delivery.status_changed` | `delivery.status.{status}` | `delivery_id`, `from`, `to`, `at` | analytics, produtos que assinam |

Eventos carregam só ids; o consumidor lê o estado atual no banco. Assim, uma mensagem duplicada ou
atrasada nunca sobrescreve estado com dado velho.

#### 7.A.3 Persistência

Escreve `notifications`, `outbox`, `preferences`, `templates`, `template_versions`, lê `deliveries`,
`delivery_attempts` e `inbox_items`. Schema completo na seção 11.

Query principal, dentro de uma transação:

```sql
INSERT INTO notifications (id, tenant_id, idempotency_key, request_hash, recipient_user_id,
                           template_key, category, priority, channels, data, status,
                           scheduled_at, expires_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
RETURNING id;

INSERT INTO outbox (aggregate_id, event_type, payload)
VALUES ($1, 'notification.requested', $2);
```

Se `RETURNING` vier vazio, a transação faz rollback e a API lê a linha existente para comparar o hash.
Notificação agendada (`status = 'scheduled'`) não grava outbox; quem grava é o scheduler.

#### 7.A.4 Algoritmos

- **Token bucket por tenant e prioridade**, em memória por pod com cota dividida pelo número de réplicas
  (`limit / replicas`). Erro aceitável de ±1 pod de cota; evita Redis só para isso.
- **Hash do corpo:** SHA-256 do JSON canônico (chaves ordenadas) para comparar repetições.
- **Paginação do inbox por cursor** `(created_at, id)`, nunca `OFFSET`.
- **Validação de webhook:** HMAC/assinatura do provedor com comparação em tempo constante.

---

### 7.B dispatcher (relay, router, scheduler)

#### 7.B.1 Diagrama de classes

```mermaid
classDiagram
    class OutboxRelay {
      -batchSize: int
      +run() void
      -claimBatch(tx) OutboxRow[]
      -publishWithConfirm(rows) void
    }
    class Router {
      +onNotificationRequested(msg) void
      -resolveChannels(n, prefs, suppression) Channel[]
      -applyQuietHours(n, prefs) Timestamp
      -render(templateVersion, data, locale) Rendered
    }
    class Scheduler {
      +tick() void
    }
    class TemplateRenderer {
      -cache: LRU~versionId, Compiled~
      +render(versionId, data) Rendered
    }
    Router --> TemplateRenderer
    Router --> OutboxWriter
    Scheduler --> OutboxWriter
```

#### 7.B.2 Contrato

| Operação | Entrada | Saída | Garantia |
|---|---|---|---|
| Relay | linhas de `outbox` com `published_at IS NULL` | mensagens persistentes no RabbitMQ | marca `published_at` só após publisher confirm |
| Router | `notification.requested` | N linhas em `deliveries` + N `delivery.created` na outbox | idempotente por `UNIQUE (notification_id, channel)` |
| Scheduler | `notifications` com `status='scheduled' AND scheduled_at <= now()` | `status='accepted'` + `notification.requested` na outbox | `FOR UPDATE SKIP LOCKED`, sem dupla ativação |

#### 7.B.3 Persistência

Relay (padrão de `postgres/transactional-outbox`):

```sql
SELECT id, event_type, routing_key, payload
FROM outbox
WHERE published_at IS NULL
ORDER BY id
LIMIT 500
FOR UPDATE SKIP LOCKED;
```

Router, em uma transação:

```sql
SELECT ... FROM notifications WHERE id = $1 AND status = 'accepted' FOR UPDATE;

INSERT INTO deliveries (id, notification_id, channel, priority, status, address, rendered,
                        not_before, expires_at)
VALUES (...)
ON CONFLICT (notification_id, channel) DO NOTHING;

UPDATE notifications SET status = 'routed' WHERE id = $1;
INSERT INTO outbox (...) VALUES (... 'delivery.created' ...);
```

Se a notificação já está `routed`, o router dá ack sem fazer nada: é a duplicata.

#### 7.B.4 Algoritmos

- **Resolução de canais:** `candidatos ∩ habilitados_pelo_usuário(categoria) − suprimidos(endereço)`.
  Categoria `security` (OTP, troca de senha) ignora opt-out, é exigência legal e de produto.
- **Horário de silêncio:** se o envio não é transacional e cai dentro de `quiet_hours` no fuso do
  usuário, `not_before` vira o fim da janela. Conversão de fuso com tz database (IANA), nunca offset fixo.
- **Renderização:** template compilado uma vez por versão e guardado em LRU (versão é imutável, então
  o cache nunca invalida).
- **Relay:** `LISTEN outbox_new` acorda o relay na hora; polling de 1 s como rede de segurança caso o
  NOTIFY se perca.

---

### 7.C channel-workers

#### 7.C.1 Diagrama de classes

```mermaid
classDiagram
    class DeliveryConsumer {
      -queue: string
      -prefetch: int
      +onMessage(msg) void
    }
    class DeliveryProcessor {
      +process(deliveryId) Outcome
      -claim(deliveryId) Delivery
      -recordAttempt(delivery, result) void
    }
    class ChannelProvider {
      <<interface>>
      +send(delivery, dedupeKey) ProviderResult
      +classify(error) Retryable | Permanent | Unknown
    }
    class SesProvider
    class FcmProvider
    class TwilioProvider
    class InAppProvider
    class RetryPolicy {
      -delays: [10s, 60s, 600s, 3600s]
      -maxAttempts: int
      +next(attempt, outcome) RetryDecision
    }
    class TokenBucket {
      +take() Promise
    }
    DeliveryConsumer --> DeliveryProcessor
    DeliveryProcessor --> ChannelProvider
    DeliveryProcessor --> RetryPolicy
    DeliveryProcessor --> TokenBucket
    ChannelProvider <|.. SesProvider
    ChannelProvider <|.. FcmProvider
    ChannelProvider <|.. TwilioProvider
    ChannelProvider <|.. InAppProvider
```

#### 7.C.2 Contrato

Entrada: `delivery.created` da fila `delivery.{channel}.{priority}`. Saída: chamada ao provedor,
linha em `delivery_attempts`, transição de estado em `deliveries`, `delivery.status_changed` na outbox.

Máquina de estados de `deliveries`:

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> skipped: opt-out / suprimido / expirado
    pending --> sending: worker reivindica
    sending --> sent: provedor aceitou
    sending --> retrying: erro retryable ou timeout
    retrying --> sending: fila de espera expira
    sending --> failed: erro permanente ou maxAttempts
    sent --> delivered: webhook de entrega
    sent --> bounced: webhook de bounce
    pending --> canceled
    retrying --> canceled
    skipped --> [*]
    delivered --> [*]
    bounced --> [*]
    failed --> [*]
    canceled --> [*]
```

| Resultado do provedor | Classificação | Ação |
|---|---|---|
| 2xx | sucesso | `sent`, ack |
| 429, 5xx, erro de rede | retryable | `retrying`, publica em `retry.{n}`, ack |
| timeout | unknown | igual retryable, **mesma** `dedupeKey` |
| 400 endereço inválido, token FCM `UNREGISTERED` | permanente | `failed`, grava em `suppressions`, ack |
| exceção no worker (bug) | — | nack sem requeue; quorum `delivery-limit` manda para DLQ |

#### 7.C.3 Persistência

Reivindicar a entrega antes de chamar o provedor:

```sql
UPDATE deliveries
SET status = 'sending', attempt_count = attempt_count + 1, updated_at = now()
WHERE id = $1
  AND status IN ('pending', 'retrying')
  AND (not_before IS NULL OR not_before <= now())
RETURNING *;
```

Zero linhas = outra instância já pegou, já terminou ou foi cancelada: ack e sai. Esse `UPDATE` condicional
é o que torna a reentrega do RabbitMQ inofensiva.

Uma delivery presa em `sending` (pod morreu entre o claim e o resultado) é recuperada pelo sweeper:
`status='sending' AND updated_at < now() - interval '5 minutes'` volta para `retrying`, e o reenvio usa
a mesma `dedupeKey`.

#### 7.C.4 Algoritmos

- **dedupeKey = `delivery_id`**, enviada ao provedor onde há suporte (Twilio `Idempotency-Key`, SES
  `X-SES-MESSAGE-TAGS` para correlação, FCM `collapse_key` para push). Onde o provedor não deduplica,
  aceitamos o risco residual de uma duplicata após timeout (registrado como não objetivo).
- **Backoff em degraus:** filas `delivery.retry.10s`, `.60s`, `.600s`, `.3600s` com `x-message-ttl` e
  dead-letter para a fila de origem. Máximo de 5 tentativas para transacional e 3 para bulk.
- **Token bucket por provedor e prioridade** dentro de cada pod: `rate_provider × share_prioridade / pods`.
  Transacional recebe 30% reservado da cota.
- **Prefetch** = 20 para e-mail, 50 para push, 5 para SMS (latência e cota diferentes).
- **Expiração:** se `expires_at < now()` no claim, vai para `skipped` sem chamar o provedor.

---

### 7.D Webhooks de provedor (dentro da notification-api)

- **Contrato:** `POST /internal/webhooks/ses` (via SNS) e `/internal/webhooks/twilio`; resposta `200`
  rápida, processamento na mesma transação curta.
- **Persistência:** `provider_events` com `UNIQUE (provider, provider_event_id)` (inbox pattern); depois
  transição `sent → delivered | bounced` em `deliveries`.
- **Algoritmo:** transição só avança na ordem da máquina de estados (`WHERE status = 'sent'`), então
  webhook atrasado ou repetido não regride estado. Bounce permanente grava em `suppressions`.

---

## 8. Estratégia de migração

Os produtos hoje chamam SES/FCM/Twilio diretamente. Migração por produto, nunca big bang:

```mermaid
flowchart LR
    F0[Fase 0<br/>serviço no ar,<br/>sem tráfego] --> F1[Fase 1<br/>shadow: produto chama direto<br/>e também a API com dry_run]
    F1 --> F2[Fase 2<br/>feature flag por produto<br/>1% -> 10% -> 50% -> 100%]
    F2 --> F3[Fase 3<br/>remover chamadas diretas<br/>e credenciais do produto]
```

- **Fase 1 (shadow):** `dry_run: true` executa tudo até o worker, que registra a tentativa sem chamar o
  provedor. Compara volume e taxa de `skipped` com o envio real. Critério de saída: divergência < 0,5%
  por 7 dias.
- **Fase 2:** flag por produto e por categoria. Ordem: marketing primeiro (tolera atraso), depois
  billing, OTP por último. Rollback = desligar a flag; o caminho antigo continua no código até a Fase 3.
- **Preferências existentes:** backfill de opt-outs atuais para `preferences` antes da Fase 2, com
  script idempotente (`ON CONFLICT DO UPDATE`).
- **Migrations de schema:** sempre expand/contract (adiciona coluna nullable, deploy que escreve nas duas,
  backfill, deploy que lê a nova, remove a antiga), porque três deployables leem as mesmas tabelas.

Trade-off: manter os dois caminhos durante a Fase 2 custa código duplicado por algumas semanas, em troca
de rollback instantâneo.

---

## 9. Estratégia de testes

| Tipo | Alvo | Como | Meta |
|---|---|---|---|
| Unit | `RetryPolicy`, classificação de erro, resolução de canais, quiet hours, token bucket | Jest, sem I/O | 95% de branches nesses módulos |
| Property-based | Quiet hours e fuso | fast-check: qualquer instante + qualquer tz IANA → `not_before` fora da janela e ≥ agora | 10k casos por execução |
| Integração | Idempotência da API, router, claim do worker, relay | Postgres e RabbitMQ reais via Testcontainers | Todos os caminhos da máquina de estados |
| Concorrência | 50 requisições paralelas com a mesma `Idempotency-Key`; 2 workers com a mesma delivery | Promise.all contra banco real (como em `postgres/race-conditions`) | 1 notification, 1 attempt bem-sucedida |
| Contrato | API pública e payload dos eventos | OpenAPI + JSON Schema validados no CI; produtos rodam testes consumer-driven | Quebra de contrato bloqueia merge |
| Provedor | Adapters SES/FCM/Twilio | Fake HTTP server com respostas 2xx, 429, 5xx, timeout, 400 | Cada código mapeado para a classificação certa |
| E2E | API → inbox e API → e-mail | Ambiente de staging, SES sandbox, caixa de captura | Smoke em todo deploy |
| Carga | 5.000 entregas/s por 10 min, com campanha de 1 M em paralelo | k6 + provedor fake com latência de 200 ms | p95 transacional < 5 s, zero perda |
| Caos | Ver abaixo | Toxiproxy, kill de pod, failover RDS | Invariantes abaixo mantidas |
| Segurança | Assinatura de webhook, token de unsubscribe, autorização por tenant | Testes de integração negativos + scan SAST | 0 críticos |
| Mutation | Módulos de retry e máquina de estados | Stryker | score ≥ 80% |

**Dados de teste:** factories que geram notificações com tenants, fusos, locales e preferências
aleatórias com seed fixa (reproduzível). Nenhum dado real de usuário em staging; endereços em domínio
de captura.

**Caos: hipóteses e invariantes.**

| Falha injetada | Invariante esperada |
|---|---|
| RabbitMQ fora por 5 min | API continua aceitando (outbox acumula); nada perdido; drena em < 10 min após volta |
| Kill -9 de worker entre claim e resposta do provedor | Sweeper recupera; reenvio com mesma dedupeKey |
| Provedor com 50% de 5xx | Retries crescem, DLQ não cresce, transacional mantém p95 |
| Failover do RDS | API retorna 503 por < 60 s; nenhum 202 sem linha gravada |
| Webhook duplicado 10x | Um só registro em `provider_events`, uma transição |

---

## 10. Estratégia de observabilidade

**Logs (JSON estruturado, pino):**

- `info`: notificação aceita, roteada, delivery em estado final. Campos: `tenant_id`, `notification_id`,
  `delivery_id`, `channel`, `priority`, `status`, `attempt`, `trace_id`.
- `warn`: retry agendado, 429 do provedor, webhook com assinatura inválida, delivery recuperada pelo sweeper.
- `error`: mensagem para DLQ, exceção não classificada, falha de publish no relay.
- Nunca logar conteúdo renderizado, telefone ou e-mail completo (mascarar).

**Métricas (Prometheus, OpenTelemetry para traces):**

| Componente | Métrica |
|---|---|
| api | `notifications_accepted_total{tenant,priority}`, `idempotent_replays_total`, `http_request_duration_seconds`, `rate_limited_total` |
| relay | `outbox_unpublished_rows`, `outbox_oldest_unpublished_age_seconds`, `publish_confirm_duration_seconds` |
| router | `deliveries_created_total{channel}`, `deliveries_skipped_total{reason}` |
| workers | `provider_requests_total{provider,outcome}`, `provider_latency_seconds`, `delivery_end_to_end_seconds{channel,priority}` (aceite → `sent`), `retries_total{step}` |
| broker | `queue_messages_ready{queue}`, `dlq_messages{queue}`, `consumers{queue}` |

Trace: `traceparent` propagado da API para a outbox, para o header AMQP e para a chamada do provedor.
Um trace mostra o caminho inteiro de uma notificação.

**Dashboard:**

1. Funil: aceitas → roteadas → enviadas → entregues, por canal.
2. Latência ponta a ponta p50/p95/p99 separada por prioridade.
3. Profundidade das filas e idade da linha mais velha na outbox.
4. Taxa de erro por provedor e por classificação.
5. DLQ por fila.
6. Bounce e complaint rate do SES (reputação).

**Alertas:**

| Condição | Severidade |
|---|---|
| `delivery_end_to_end_seconds{priority="transactional"}` p95 > 5 s por 5 min | page |
| `outbox_oldest_unpublished_age_seconds` > 60 s | page |
| DLQ > 0 em fila transacional | page |
| Erro do provedor > 10% por 10 min | ticket + page se transacional |
| Bounce rate SES > 4% | ticket (SES suspende em 10%) |
| API 5xx > 0,1% por 5 min | page |

**SLOs e error budget:**

- Ingestão: 99,9% dos `POST` com resposta não 5xx em < 100 ms → 43 min de budget por mês.
- Transacional: 99% das entregas chegam ao provedor em < 5 s.
- Integridade: 0 notificações aceitas sem estado final após 24 h (job de reconciliação diário; qualquer
  ocorrência é incidente).

Budget gasto acima de 50% no mês congela deploys de funcionalidade nos componentes afetados.

---

## 11. Data stores

### 11.1 PostgreSQL 16 (RDS)

Fonte da verdade de tudo: estado, histórico e outbox. Escolhido porque precisamos de transação entre a
intenção (`notifications`), o efeito (`deliveries`) e o evento (`outbox`), e de `UNIQUE` para idempotência.

```sql
CREATE TABLE notifications (
  id                 uuid PRIMARY KEY,
  tenant_id          text        NOT NULL,
  idempotency_key    text        NOT NULL,
  request_hash       bytea       NOT NULL,
  recipient_user_id  text        NOT NULL,
  template_key       text        NOT NULL,
  category           text        NOT NULL,
  priority           text        NOT NULL CHECK (priority IN ('transactional', 'bulk')),
  channels           text[]      NOT NULL,
  data               jsonb       NOT NULL,
  status             text        NOT NULL CHECK (status IN ('scheduled', 'accepted', 'routed', 'canceled')),
  scheduled_at       timestamptz,
  expires_at         timestamptz,
  batch_id           uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX ON notifications (scheduled_at) WHERE status = 'scheduled';
CREATE INDEX ON notifications (batch_id) WHERE batch_id IS NOT NULL;

CREATE TABLE deliveries (
  id               uuid        NOT NULL,
  notification_id  uuid        NOT NULL,
  channel          text        NOT NULL CHECK (channel IN ('email', 'push', 'sms', 'inapp')),
  priority         text        NOT NULL,
  address          text        NOT NULL,
  rendered         jsonb       NOT NULL,
  status           text        NOT NULL,
  attempt_count    int         NOT NULL DEFAULT 0,
  not_before       timestamptz,
  expires_at       timestamptz,
  provider_msg_id  text,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at),
  UNIQUE (notification_id, channel, created_at)
) PARTITION BY RANGE (created_at);
CREATE INDEX ON deliveries (notification_id);
CREATE INDEX ON deliveries (updated_at) WHERE status = 'sending';
CREATE INDEX ON deliveries (provider_msg_id) WHERE provider_msg_id IS NOT NULL;

CREATE TABLE delivery_attempts (
  delivery_id   uuid        NOT NULL,
  attempt       int         NOT NULL,
  outcome       text        NOT NULL,
  http_status   int,
  error         text,
  latency_ms    int,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (delivery_id, attempt, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE outbox (
  id            bigserial   PRIMARY KEY,
  aggregate_id  uuid        NOT NULL,
  event_type    text        NOT NULL,
  routing_key   text        NOT NULL,
  payload       jsonb       NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz
);
CREATE INDEX ON outbox (id) WHERE published_at IS NULL;

CREATE TABLE templates (
  id          uuid PRIMARY KEY,
  key         text NOT NULL,
  channel     text NOT NULL,
  locale      text NOT NULL,
  active_version int,
  UNIQUE (key, channel, locale)
);

CREATE TABLE template_versions (
  template_id uuid NOT NULL REFERENCES templates (id),
  version     int  NOT NULL,
  subject     text,
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, version)
);

CREATE TABLE preferences (
  user_id      text PRIMARY KEY,
  opt_outs     jsonb NOT NULL DEFAULT '{}',
  quiet_hours  jsonb,
  timezone     text NOT NULL DEFAULT 'UTC',
  locale       text NOT NULL DEFAULT 'en',
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE suppressions (
  channel     text NOT NULL,
  address     text NOT NULL,
  reason      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel, address)
);

CREATE TABLE provider_events (
  provider           text NOT NULL,
  provider_event_id  text NOT NULL,
  payload            jsonb NOT NULL,
  received_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_event_id)
);

CREATE TABLE inbox_items (
  id          uuid        PRIMARY KEY,
  user_id     text        NOT NULL,
  delivery_id uuid        NOT NULL UNIQUE,
  title       text        NOT NULL,
  body        text        NOT NULL,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON inbox_items (user_id, created_at DESC, id DESC);
```

Nota: `deliveries` particionada por `created_at` obriga a chave de partição em toda `UNIQUE`. Para a
dedupe do router continuar valendo, `deliveries.created_at` é copiado de `notifications.created_at`
(não usa `now()`) e o id é determinístico, `uuidv5(notification_id || channel)`. Uma segunda execução do
router gera exatamente a mesma chave e cai no `ON CONFLICT`. A mensagem `delivery.created` carrega
`delivery_id` e `created_at`, então o `UPDATE` de claim filtra pelos dois e atinge uma única partição.

**Particionamento e retenção:** `deliveries` e `delivery_attempts` em partições mensais (pg_partman).
Retenção de 90 dias online; partições antigas exportadas para S3 em Parquet e removidas com `DROP`
(sem `DELETE` em massa, sem bloat). `outbox` limpa linhas publicadas há > 7 dias em lotes.

**Acessos principais e expectativa:**

| Acesso | Índice | Expectativa |
|---|---|---|
| Insert de notificação + outbox | PK, unique | < 5 ms |
| Claim do relay (500 linhas) | parcial `published_at IS NULL` | < 10 ms |
| Claim do worker por id | PK | < 2 ms |
| Status por notificação | `deliveries (notification_id)` | < 10 ms |
| Inbox do usuário (50 itens) | `(user_id, created_at DESC, id DESC)` | < 10 ms |
| Webhook por `provider_msg_id` | parcial | < 5 ms |

Volume estimado: 50 M deliveries/mês × ~1 KB = ~50 GB/mês; com 90 dias online, ~150 GB + índices.
Pico de escrita: 5.000 deliveries/s × (1 insert + 2 updates + 1 attempt + 1 outbox) ≈ 25 k writes/s,
dentro do que um `db.r6g.2xlarge` sustenta com `synchronous_commit` padrão e batch no router. A réplica
de leitura atende `GET /v1/notifications/{id}` e o inbox.

### 11.2 RabbitMQ 4 (Amazon MQ)

Só transporte; nada nele é fonte da verdade.

| Objeto | Tipo | Configuração |
|---|---|---|
| exchange `notifications` | topic | durável |
| `notification.requested` | quorum | consumida pelo router |
| `delivery.{email,push,sms,inapp}.{transactional,bulk}` | quorum, 8 filas | `x-delivery-limit: 5`, DLX `dlx` |
| `delivery.retry.{10s,60s,600s,3600s}` | quorum | `x-message-ttl`, DLX volta para `notifications` com routing key original |
| `dlq.{fila}` | quorum | sem consumidor automático; reprocesso manual pelo operador |

Publisher confirms no relay, ack manual nos consumidores, mensagens persistentes. Expectativa: < 20 ms
do publish ao consumo com filas vazias.

### 11.3 S3

Arquivo de partições antigas de `deliveries`/`delivery_attempts` em Parquet, consultável via Athena para
auditoria. Lifecycle para Glacier após 1 ano.

---

## 12. Stack tecnológico

| Camada | Escolha | Por quê |
|---|---|---|
| Linguagem / framework | Node 24 + NestJS | Stack que o time já opera em `nest-iap-backend`; I/O-bound, encaixa bem |
| Banco | PostgreSQL 16 (RDS Multi-AZ) | Transação + `UNIQUE` + `SKIP LOCKED` + particionamento nativo |
| Broker | RabbitMQ 4 (Amazon MQ), quorum queues | Ack por mensagem, DLX, TTL, `delivery-limit`, filas baratas |
| Drivers | `pg`, `amqplib` | Diretos, sem ORM nas queries de claim (controle total do SQL) |
| Templates | Handlebars | Sem lógica arbitrária no template; compilação cacheável |
| Validação | JSON Schema (via OpenAPI) | Mesmo artefato serve de contrato e de validação |
| Observabilidade | OpenTelemetry, Prometheus, Grafana, pino | Padrão aberto, sem lock-in |
| Infra | EKS + KEDA, Terraform | Escala de worker por fila; já usado em `getjar-infrastructure` |
| Provedores | SES, FCM/APNs, Twilio | Já contratados |

**Excluídos e por quê:**

- **Kafka / MSK:** replay e ordem por partição não são necessidades; custo operacional e de ack por
  mensagem maior. Ver ADR.
- **SQS/SNS:** viável, mas DLQ e retry com degraus exigiriam mais filas e Lambdas; perde a paridade com o
  ambiente local já montado. Ver ADR.
- **Redis:** rate limiting distribuído não justifica mais um store; token bucket por pod atende.
- **Temporal / Step Functions:** fluxo tem 2 etapas e uma máquina de estados pequena; um workflow engine
  seria mais pesado que o problema.
- **ORM nas rotas quentes:** claim, relay e idempotência dependem de SQL exato (`ON CONFLICT`,
  `SKIP LOCKED`, `RETURNING`).

**UI:** não há UI própria; inbox é exibido pelo app dos produtos via `GET /v1/inbox`. Gestão de templates
via API e, numa segunda fase, pelo painel admin existente.
