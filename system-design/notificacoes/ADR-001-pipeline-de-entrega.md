# ADR-001: Pipeline de entrega de notificações com Postgres + outbox + RabbitMQ

- **Status:** Aceito
- **Data:** 2026-10-22
- **Contexto do design:** [`README.md`](README.md)

## Contexto

Produtos internos chamam SES, FCM e Twilio direto dentro do request HTTP. Isso acopla a latência do
produto à do provedor, perde mensagens quando o provedor falha, duplica mensagens quando o produto faz
retry, e não deixa um lugar único para preferências, prioridade e status.

Forças que a decisão precisa equilibrar:

1. **Nenhuma perda** de notificação aceita, mesmo com broker ou provedor fora.
2. **Sem duplicata do nosso lado**, mesmo com retry do cliente e reentrega do broker.
3. **Isolamento de prioridade:** OTP em < 5 s p95 com campanha de 1 M em andamento.
4. **Vazão:** 1.000/s sustentado, 5.000/s de pico.
5. **Custo operacional** compatível com um time pequeno que já opera NestJS, Postgres e RabbitMQ.

O provedor não participa de transação nenhuma, então exactly-once ponta a ponta é impossível. A pergunta
real é: onde fica a fonte da verdade, como o evento sai dela sem dual write, e como o reenvio fica
inofensivo.

## Decisão

1. **Postgres é a fonte da verdade.** `notifications`, `deliveries`, `delivery_attempts` e `outbox`
   vivem no mesmo banco e são escritas na mesma transação.
2. **Eventos saem pelo transactional outbox.** Um relay lê `outbox` com `FOR UPDATE SKIP LOCKED`,
   publica no RabbitMQ com publisher confirms e só então marca `published_at`. Acordado por
   `LISTEN/NOTIFY`, com polling de 1 s como rede de segurança.
3. **RabbitMQ (quorum queues) é o transporte**, com uma fila por canal × prioridade, retry por filas de
   espera com TTL, `x-delivery-limit` e DLQ.
4. **At-least-once em todo salto + idempotência em todo consumidor:**
   - API: `UNIQUE (tenant_id, idempotency_key)` + hash do corpo.
   - Router: delivery com id determinístico `uuidv5(notification_id || channel)` + `ON CONFLICT DO NOTHING`.
   - Worker: claim por `UPDATE ... WHERE status IN ('pending','retrying') RETURNING`.
   - Webhook: `UNIQUE (provider, provider_event_id)` e transições só para frente.
   - Provedor: `delivery_id` como chave de dedupe onde há suporte.
5. **Mensagens carregam só ids.** O consumidor lê o estado atual no banco; mensagem velha ou repetida
   não sobrescreve estado novo.
6. **Três deployables** (`notification-api`, `dispatcher`, `channel-workers`) sobre um banco, com
   fronteira de módulo dentro de cada um.

## Alternativas descartadas

### A. Chamar o provedor de forma síncrona na API (status quo melhorado)

Adicionar retry e timeout na chamada direta.

- **Descartada porque:** a latência do `POST` continua sendo a do provedor; retry dentro do request
  segura conexão e thread do produto; se o pod morre durante o retry, a mensagem some. Não resolve
  prioridade nem preferências.

### B. Dual write: gravar no banco e publicar no broker na sequência

- **Descartada porque:** `postgres/transactional-outbox/01_dual_write.js` provou os dois modos de falha:
  grava e cai antes do publish (evento perdido) ou publica e o banco rejeita (evento fantasma). Nenhuma
  ordem das duas escritas é segura.

### C. Kafka (MSK) como log central

- **Prós reais:** replay de histórico, vazão muito acima da necessária, ordem por partição.
- **Descartada porque:**
  - Ack é por offset da partição, não por mensagem. Uma mensagem que precisa esperar 10 min para retry
    bloqueia a partição ou exige tópicos de retry e consumidores extras, que reconstroem à mão o que o
    RabbitMQ já tem (TTL + DLX).
  - Isolamento de prioridade exige tópicos e consumer groups separados; o mesmo que filas, com mais
    peças.
  - Paralelismo limitado ao número de partições; escalar worker além disso exige reparticionar.
  - Replay não é requisito: o histórico está em `deliveries`.
  - Continua precisando de outbox (Kafka também não participa da transação do Postgres).
- **Reabrir se:** outros times precisarem consumir o stream de status com replay, ou vazão passar de
  ~50 k/s.

### D. SQS + SNS (gerenciado AWS)

- **Prós reais:** zero operação de broker, escala automática, DLQ nativa.
- **Descartada porque:**
  - Backoff com degraus (10 s, 1 min, 10 min, 1 h) passa do limite de 15 min do `DelaySeconds` e do
    `VisibilityTimeout` usado como retry fica acoplado ao tempo de processamento.
  - Standard queue já entrega duplicata e fora de ordem; FIFO tem limite de vazão por grupo e custo
    maior. Idempotência continua obrigatória do mesmo jeito.
  - Ambiente local (LocalStack) diverge do comportamento real; o RabbitMQ local é o mesmo de produção.
  - Continua precisando de outbox.
- **Reabrir se:** o custo de operar Amazon MQ virar problema maior que o de adaptar o retry.

### E. Fila só no Postgres (`SELECT ... FOR UPDATE SKIP LOCKED` como broker)

- **Prós reais:** um sistema a menos, transação única até o claim, sem outbox.
- **Descartada porque:**
  - Workers fazendo polling em `deliveries` a 5.000/s geram carga constante de leitura e locks no
    primário, competindo com a ingestão.
  - Prioridade, backoff e DLQ viram colunas e queries que reimplementam um broker.
  - Linhas atualizadas em alta taxa geram bloat e pressão no autovacuum na tabela mais quente.
- **Aproveitado em parte:** o scheduler usa exatamente esse padrão para `scheduled_at`, onde a taxa é
  baixa e a capacidade de cancelar/editar uma linha vale mais que a latência.

### F. Workflow engine (Temporal, Step Functions)

- **Prós reais:** retries, timers e histórico prontos; visualização de cada execução.
- **Descartada porque:** o fluxo tem duas etapas (rotear, entregar) e uma máquina de estados de 9
  estados. O engine adiciona um cluster (ou custo por transição) e um modelo de programação novo para
  um problema que `deliveries.status` resolve. Step Functions cobra por transição de estado: em 50 M
  entregas/mês com ~4 transições cada, o custo supera o do RDS + Amazon MQ juntos.

### G. Microsserviço por domínio (templates, preferências, entrega, inbox), cada um com seu banco

- **Descartada porque:** aceitar a notificação, resolver preferências e criar deliveries precisaria de
  saga entre serviços para algo que hoje é uma transação local. Times e cargas não justificam: a única
  dimensão que escala diferente é o envio por canal, e ela já está isolada em `channel-workers`.
- **Reabrir se:** times diferentes passarem a ser donos de templates ou inbox com ciclos de deploy
  independentes.

### H. Plugin `rabbitmq_delayed_message_exchange` para agendamento e retry

- **Descartada porque:** a mensagem atrasada fica em um único nó (não replicada como quorum queue), não
  é cancelável e não aparece em query. Agendamento precisa ser cancelável; o banco já tem a linha.

### I. Garantir ordem por usuário (consistent hash exchange / single active consumer)

- **Descartada porque:** limita paralelismo a uma partição por usuário e um usuário quente (campanha)
  trava a fila dele. Nenhum caso de uso atual depende de ordem; quem precisar usa `scheduled_at` ou
  sequência no conteúdo.

## Consequências

**Positivas**

- Broker pode ser perdido por completo: a outbox acumula e drena na volta; deliveries pendentes podem
  ser republicadas a partir do banco.
- Toda duplicata (cliente, relay, broker, webhook) cai em uma checagem de `UNIQUE` ou `UPDATE`
  condicional, testável com Postgres real.
- OTP e campanha não disputam fila nem cota.
- Mesmo stack das POCs e do backend existente; o time não aprende ferramenta nova para operar.

**Negativas e como mitigamos**

| Consequência | Mitigação |
|---|---|
| Dois sistemas para operar (RDS + Amazon MQ) | Ambos gerenciados; alertas na idade da outbox e na profundidade das filas |
| Relay adiciona 50–200 ms | Dentro do budget de 5 s; `LISTEN/NOTIFY` evita esperar o poll |
| Postgres é gargalo de escrita (~25 k writes/s no pico) | Batch no router, particionamento mensal, réplica para leitura; reavaliar ao passar de 60% de CPU no primário |
| ~21 filas para monitorar (8 principais, 8 DLQs, 4 de retry, 1 do router) | Declaradas por código na subida do worker; dashboard por padrão de nome |
| Duplicata residual quando o provedor não deduplica e a resposta se perde | Aceita e documentada como não objetivo; medida por `provider_requests_total{outcome="timeout"}` |
| Schema compartilhado entre três deployables | Migrations expand/contract obrigatórias |

## Critérios para revisitar esta decisão

- Vazão sustentada acima de 20 k entregas/s ou CPU do primário acima de 60% por uma semana.
- Um segundo consumidor precisar de replay do stream de status (aponta para Kafka na saída, mantendo
  o resto).
- Um caso de uso de negócio exigir ordem por usuário.
- Custo de Amazon MQ + horas de operação superar o de SQS com o retry adaptado.
