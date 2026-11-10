# System Design: plataforma de notificações

Um serviço único que envia avisos para usuários: **e-mail, push, SMS e mensagens dentro do app**.

O porquê de cada escolha está no [ADR-001](ADR-001-pipeline-de-entrega.md).
Palavras técnicas estão explicadas no [Glossário](#glossário), no fim.

---

## 1. O problema

Hoje cada produto (login, pagamentos, jogos, marketing) chama o serviço de envio direto (SES, Twilio...).
Isso causa:

- **Lentidão:** se o serviço de e-mail fica lento, o produto fica lento junto.
- **Perda:** se o envio falha, a mensagem some sem registro.
- **Duplicata:** se o produto tenta de novo, o usuário recebe duas vezes.
- **Bagunça:** ninguém respeita em um só lugar o "não quero receber" do usuário.
- **Fila errada:** uma campanha de marketing para 1 milhão de pessoas atrasa o código de login.

---

## 2. Objetivos

- **Rápido:** o produto pede o envio e recebe resposta em menos de 0,1 s.
- **Nada se perde:** todo pedido aceito termina com um resultado registrado.
- **Sem repetição:** pedir duas vezes não gera duas mensagens.
- **Urgente primeiro:** código de login chega em até 5 s, mesmo durante uma campanha.
- **Aguenta volume:** 1.000 envios por segundo, com picos de 5.000.
- **Respeita o usuário:** "não me mande marketing" e "não me incomode à noite".
- **Dá pra rastrear:** dá pra perguntar "essa mensagem chegou?".

---

## 3. O que NÃO vamos fazer

- **Garantir entrega "exatamente uma vez".** Impossível: o serviço externo não está sob nosso controle.
  Garantimos "pelo menos uma vez" e evitamos repetição do nosso lado.
- **Garantir ordem.** Duas mensagens podem chegar invertidas. Nada hoje precisa disso.
- **Ferramenta de campanha ou editor visual.** O produto manda a lista pronta.
- **Medir abertura e clique.** Isso é de outro sistema.
- **Rodar em várias regiões ao mesmo tempo.** Caro demais para o ganho.
- **Chat entre usuários.**

---

## 4. Regras de ouro

- **O banco de dados é a verdade.** A fila só transporta. Se a fila sumir, o banco reconstrói tudo.
- **Nunca gravar em dois lugares "ao mesmo tempo".** Usamos o padrão *outbox* (ver glossário).
- **Toda mensagem pode chegar repetida.** Cada parte sabe ignorar repetição.
- **Demorou demais = "não sei".** Não é sucesso nem falha. Tenta de novo, com a mesma etiqueta.
- **Urgente e marketing nunca dividem fila.**
- **Limites de velocidade são definidos por nós**, não descobertos quando o provedor reclama.
- **Simples primeiro.** 3 programas e 1 banco. Só dividir mais quando os números pedirem.

---

## 5. Como funciona

### 5.1 Visão geral

```mermaid
flowchart LR
    P[Produto] -->|pede envio| API[API]
    API -->|grava pedido| DB[(Banco)]
    DB --> D[Distribuidor]
    D -->|1 tarefa por canal| Q{{Fila}}
    Q --> W[Entregadores]
    W --> E[E-mail / Push / SMS]
    W -->|grava resultado| DB
```

Passo a passo:

1. O produto pede: "avise o usuário X sobre o recibo". A **API** grava no banco e responde na hora.
2. O **distribuidor** lê o pedido, vê as preferências do usuário e cria uma tarefa por canal
   (ex.: uma para e-mail, outra para push).
3. Cada tarefa vai para uma **fila**.
4. Os **entregadores** (workers) pegam as tarefas e chamam o serviço externo.
5. O resultado é gravado no banco. Depois, o provedor avisa se chegou ou não (*webhook*).

### 5.2 Onde roda

Tudo na AWS, em contêineres (Kubernetes):

- **API:** 3 a 10 cópias.
- **Distribuidor:** 2 a 6 cópias.
- **Entregadores:** um grupo por canal. Crescem conforme a fila enche.
- **Banco:** PostgreSQL com cópia reserva.
- **Fila:** RabbitMQ com 3 servidores.

Os entregadores crescem pelo **tamanho da fila**, não pelo uso de CPU, porque passam o tempo esperando
resposta da rede.

### 5.3 Quem usa

| Quem | O que faz |
|---|---|
| Produto | Envia, agenda, envia em lote, consulta status |
| Usuário | Lê mensagens no app, muda preferências, se descadastra |
| Operador | Reprocessa mensagens com erro, cancela campanha |
| Provedor | Avisa se entregou ou voltou |

---

## 6. Decisões e trocas

Toda escolha tem lado bom e lado ruim:

| Decisão | Ganho | Custo |
|---|---|---|
| 3 programas, 1 banco (não microsserviços) | Tudo numa transação só; time pequeno opera | Mudar tabela exige cuidado; o banco pode virar gargalo |
| Banco + outbox + RabbitMQ (não Kafka/SQS) | Nada se perde; fila já tem retry e erro prontos | Dois sistemas para cuidar |
| 1 pedido vira N tarefas (uma por canal) | E-mail pode falhar sem afetar o push | Mais uma etapa; mais linhas no banco |
| Filas separadas por canal e urgência | Login não espera campanha | Muitas filas para monitorar |
| Tentar de novo via "filas de espera" | Se o programa reinicia, nada se perde | Tempos de espera fixos (10 s, 1 min, 10 min, 1 h) |
| Agendamento pelo banco | Dá pra cancelar e editar | Precisão de ~1 segundo |
| Sem ordem garantida | Escala fácil | "Enviado" pode chegar antes de "Confirmado" |

---

## 7. As peças por dentro

### 7.A API

Porta de entrada. Recebe pedidos e responde rápido.

**Principais rotas:**

| Rota | Para quê |
|---|---|
| `POST /v1/notifications` | Pedir um envio |
| `GET /v1/notifications/{id}` | Ver o status |
| `POST /v1/notifications/{id}/cancel` | Cancelar |
| `POST /v1/notifications:batch` | Enviar para até 1.000 pessoas |
| `GET /v1/inbox` | Usuário lê mensagens no app |
| `GET/PUT /v1/preferences` | Usuário vê/muda preferências |
| `GET /v1/unsubscribe?token=` | Link de descadastro |
| `POST /internal/webhooks/{provedor}` | Provedor avisa o resultado |

**Exemplo de pedido:**

```json
{
  "recipient": { "user_id": "u_123" },
  "template_key": "payment.receipt",
  "category": "billing",
  "priority": "transactional",
  "channels": ["email", "push"],
  "data": { "amount": "10.00" },
  "expires_at": "2026-10-22T18:00:00Z"
}
```

- `channels`: canais possíveis. Os que o usuário bloqueou são removidos.
- `expires_at`: depois dessa hora, não envia (ex.: código de login vencido).

**Como evita duplicata:** o produto manda uma etiqueta única (`Idempotency-Key`).
Se mandar de novo com a mesma etiqueta, a API devolve a resposta antiga em vez de criar outra.
Mesma etiqueta com conteúdo diferente = erro `409`.

**Gravação:** pedido + aviso na outbox, juntos, numa única transação:

```sql
INSERT INTO notifications (...) VALUES (...)
ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;  -- já existe? ignora

INSERT INTO outbox (event_type, payload) VALUES ('notification.requested', ...);
```

**Outros cuidados:**

- Limite de pedidos por cliente (para ninguém monopolizar).
- Paginação do inbox por "marcador" (cursor), não por número de página.
- Webhooks têm assinatura verificada, para ninguém falsificar.

### 7.B Distribuidor

Tem 3 tarefas:

1. **Mensageiro (relay):** lê a outbox e publica na fila. Só marca como "publicado" depois que a fila
   confirma.
2. **Roteador:** transforma um pedido em tarefas por canal. Aplica preferências e monta o texto final.
3. **Agendador:** a cada segundo, procura pedidos agendados cuja hora chegou.

**Regras do roteador:**

- Canais finais = canais pedidos − bloqueados pelo usuário − endereços inválidos.
- Mensagens de **segurança** (login, troca de senha) ignoram o "não quero receber".
- **Horário de silêncio:** marketing durante a noite do usuário espera até de manhã.
- Se o pedido já foi processado, ignora (é repetição).

### 7.C Entregadores

Pegam uma tarefa da fila e chamam o provedor.

**Antes de enviar, "reservam" a tarefa no banco:**

```sql
UPDATE deliveries SET status = 'sending'
WHERE id = $1 AND status IN ('pending', 'retrying')
RETURNING *;
```

Se ninguém foi atualizado, outro entregador já pegou. Então ignora. É isso que torna repetição inofensiva.

**Ciclo de vida de uma entrega:**

```mermaid
stateDiagram-v2
    [*] --> pendente
    pendente --> pulada: bloqueado ou vencido
    pendente --> enviando
    enviando --> enviada: provedor aceitou
    enviando --> esperando: erro temporário
    esperando --> enviando: tenta de novo
    enviando --> falhou: erro definitivo
    enviada --> entregue: provedor confirmou
    enviada --> voltou: endereço não existe
```

**O que fazer com cada resposta:**

| Resposta do provedor | Ação |
|---|---|
| OK | Marca como enviada |
| Erro temporário (sobrecarga, rede) | Espera e tenta de novo |
| Demorou demais | Tenta de novo com a **mesma** etiqueta |
| Endereço inválido | Marca como falhou e bloqueia o endereço |
| Bug no nosso código | Vai para a fila de erros (DLQ) para um humano olhar |

**Outros cuidados:**

- Esperas entre tentativas: 10 s, 1 min, 10 min, 1 h. Máximo de 5 tentativas (urgente) ou 3 (marketing).
- 30% da cota do provedor é reservada para mensagens urgentes.
- Se um entregador morrer no meio do envio, um "faxineiro" (*sweeper*) devolve a tarefa à fila após 5 min.

### 7.D Retorno do provedor (webhooks)

O provedor avisa: "entregue" ou "voltou".

- Cada aviso é gravado uma vez só (avisos repetidos são ignorados).
- O status só anda para frente. Um aviso atrasado não volta o status para trás.

---

## 8. Como migrar sem quebrar nada

Um produto por vez, nunca tudo de uma vez:

1. **Fase 0:** serviço no ar, sem uso.
2. **Fase 1 (sombra):** o produto continua enviando do jeito antigo e também chama o novo serviço em
   "modo teste" (não envia de verdade). Comparamos os números.
3. **Fase 2:** liga aos poucos: 1% → 10% → 50% → 100%. Marketing primeiro, login por último.
   Deu problema? Desliga a chave.
4. **Fase 3:** remove o código antigo.

Mudanças no banco são feitas em etapas (adiciona o novo, migra, remove o velho), porque 3 programas
usam as mesmas tabelas.

---

## 9. Testes

| Tipo | O que testa |
|---|---|
| Unitário | Regras puras: tentativas, preferências, horário de silêncio |
| Com dados aleatórios | Horário de silêncio em qualquer fuso horário |
| Integração | Com banco e fila de verdade (Testcontainers) |
| Concorrência | 50 pedidos iguais ao mesmo tempo geram só 1 envio |
| Contrato | A API não muda sem avisar |
| Provedor falso | Cada tipo de erro é tratado certo |
| Ponta a ponta | Fluxo completo em ambiente de teste |
| Carga | 5.000/s durante 10 min, com campanha rodando |
| Caos | Derrubar coisas de propósito (ver abaixo) |
| Segurança | Assinaturas e permissões |

**Caos: derrubamos algo e conferimos o resultado.**

| O que derrubamos | O que deve acontecer |
|---|---|
| Fila fora por 5 min | API continua aceitando; nada se perde |
| Entregador morto no meio do envio | Faxineiro recupera a tarefa |
| Provedor com 50% de erro | Mais tentativas, mas urgentes seguem rápidas |
| Banco trocando para o reserva | Menos de 1 min fora; nada aceito se perde |
| Mesmo webhook 10 vezes | Só 1 registro |

---

## 10. Monitoramento

**Logs:** cada linha tem o id da notificação e da entrega. Nunca grava e-mail ou telefone completos.

**O que medimos:**

- Pedidos aceitos, repetidos e bloqueados por limite.
- Itens parados na outbox (e há quanto tempo).
- Tamanho de cada fila e da fila de erros.
- Tempo total do pedido até o envio, por urgência.
- Erros por provedor.

**Painel:** funil (aceitas → enviadas → entregues), tempo de entrega, filas, erros e taxa de retorno.

**Alarmes que acordam alguém:**

- Mensagem urgente levando mais de 5 s.
- Outbox parada há mais de 1 min.
- Qualquer item na fila de erros das mensagens urgentes.
- API com erros acima de 0,1%.

**Metas (SLO):**

- 99,9% dos pedidos respondidos rápido e sem erro.
- 99% das mensagens urgentes chegam ao provedor em até 5 s.
- Zero pedidos sem resultado depois de 24 h.

Se a meta do mês estiver em risco, paramos de lançar novidades e focamos em estabilidade.

---

## 11. Onde os dados ficam

### 11.1 PostgreSQL (banco principal)

Guarda tudo. Escolhido porque permite gravar várias coisas juntas (transação) e impedir repetição (`UNIQUE`).

| Tabela | O que guarda |
|---|---|
| `notifications` | O pedido original |
| `deliveries` | Uma linha por canal (o e-mail, o push...) |
| `delivery_attempts` | Cada tentativa de envio |
| `outbox` | Eventos esperando para ir para a fila |
| `templates` / `template_versions` | Modelos de texto |
| `preferences` | O que cada usuário aceita receber |
| `suppressions` | Endereços bloqueados (inválidos) |
| `provider_events` | Avisos recebidos dos provedores |
| `inbox_items` | Mensagens dentro do app |

Exemplo simplificado:

```sql
CREATE TABLE notifications (
  id               uuid PRIMARY KEY,
  tenant_id        text NOT NULL,       -- qual produto pediu
  idempotency_key  text NOT NULL,       -- etiqueta anti-repetição
  recipient_user_id text NOT NULL,
  priority         text NOT NULL,       -- 'transactional' ou 'bulk'
  status           text NOT NULL,       -- 'scheduled', 'accepted', 'routed', 'canceled'
  scheduled_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)   -- impede pedido duplicado
);

CREATE TABLE outbox (
  id           bigserial PRIMARY KEY,
  event_type   text NOT NULL,
  payload      jsonb NOT NULL,
  published_at timestamptz              -- vazio = ainda não foi para a fila
);
```

**Tabelas grandes** (`deliveries`, `delivery_attempts`) são divididas por mês. Depois de 90 dias, o mês
antigo vai para o S3 e é apagado de uma vez.

**Volume:** ~50 milhões de entregas por mês, ~50 GB por mês.

### 11.2 RabbitMQ (fila)

Só transporta. Nada importante mora só aqui.

- **8 filas de trabalho:** 4 canais × 2 urgências (ex.: `delivery.email.transactional`).
- **4 filas de espera:** 10 s, 1 min, 10 min, 1 h. Quando o tempo acaba, a mensagem volta para a fila
  original.
- **Filas de erro (DLQ):** um humano decide o que fazer.

### 11.3 S3

Arquivo morto das entregas antigas, para auditoria.

---

## 12. Tecnologias

| Para quê | Escolha | Por quê |
|---|---|---|
| Código | Node + NestJS | O time já usa |
| Banco | PostgreSQL | Transação, anti-repetição, fila simples |
| Fila | RabbitMQ | Retry, fila de erros, confirmação por mensagem |
| Modelos de texto | Handlebars | Simples e seguro |
| Monitoramento | OpenTelemetry, Prometheus, Grafana | Padrão aberto |
| Infra | Kubernetes (EKS) + KEDA + Terraform | Escala pelo tamanho da fila |
| Provedores | SES, FCM, Twilio | Já contratados |

**Deixados de fora:** Kafka, SQS, Redis, Temporal e ORM. Motivos no [ADR](ADR-001-pipeline-de-entrega.md).

---

## Base: POCs anteriores

Este design reaproveita o que já foi testado:

| Ideia | POC |
|---|---|
| Etiqueta anti-repetição com `UNIQUE` | `postgres/idempotency` |
| "Demorou = não sei", só repetir com etiqueta | `postgres/retries-falhas-parciais` |
| Outbox | `postgres/transactional-outbox` |
| Retry, fila de erros, confirmação | `rabbitmq/ack-retry-dlq` |

---

## Glossário

- **API:** a "porta" que outros sistemas usam para falar com o nosso.
- **Provedor:** serviço externo que entrega de fato (SES = e-mail, FCM = push, Twilio = SMS).
- **Fila / broker:** lista de tarefas pendentes. Quem produz coloca, quem trabalha tira.
- **Worker (entregador):** programa que pega tarefas da fila e executa.
- **Transação:** várias gravações que acontecem todas juntas ou nenhuma.
- **Dual write:** gravar no banco e na fila separadamente. Se cair no meio, um tem e o outro não.
- **Outbox:** em vez de publicar direto na fila, grava o evento numa tabela do banco junto com os dados.
  Depois um programa lê essa tabela e publica. Assim nada se perde.
- **Idempotência:** fazer a mesma coisa duas vezes dá o mesmo resultado que fazer uma vez.
- **Idempotency-Key:** etiqueta única que o cliente manda para o servidor reconhecer repetições.
- **At-least-once:** "pelo menos uma vez". Pode repetir, mas nunca some.
- **Retry:** tentar de novo.
- **DLQ (fila de erros):** onde vão mensagens que falharam demais, para um humano olhar.
- **Webhook:** o provedor chama a gente para avisar algo.
- **OTP:** código de uso único (ex.: código de login por SMS).
- **Token bucket:** controle de velocidade. Cada envio gasta uma ficha; as fichas se recarregam com o tempo.
- **p95 / p99:** 95% (ou 99%) dos casos ficam abaixo desse tempo.
- **SLO:** meta de qualidade combinada (ex.: 99,9% sem erro).
- **ADR:** documento que registra uma decisão e por que as alternativas foram descartadas.
