# POC: Transactional outbox no PostgreSQL

Checklist 8 do plano de estudos (Semanas 5–6, Filas e sistemas distribuídos).

> Criar um padrão transactional outbox no PostgreSQL.

Pré-requisitos: `postgres/retries-falhas-parciais` (inbox, "timeout é não sei") e `rabbitmq/ack-retry-dlq`
(publisher confirms). Aqui os dois se juntam: o estado no Postgres e o evento no RabbitMQ não podem divergir.

Stack: PostgreSQL 16, RabbitMQ 4.1, Node 24, `pg` 8, `amqplib` 0.10.

```bash
docker compose up -d
npm install
node 01_dual_write.js
node 02_outbox.js
node 03_relays_concorrentes.js
node 04_cursor_por_id.js
node 05_broker_fora.js
node 06_listen_notify.js
```

Cada script recria o schema (`sql/01_setup.sql`) e a fila, então podem rodar em qualquer ordem e quantas vezes quiser.

---

## 1. O problema: dual write

Uma operação precisa fazer duas escritas em dois sistemas que não compartilham transação:

```
INSERT pedido  (Postgres)     +     publish pedido.criado  (RabbitMQ)
```

Não existe ordem segura entre as duas. `01_dual_write.js`:

| Cenário | Pedidos no banco | Mensagens na fila | Resultado |
|---|---|---|---|
| grava, cai antes do publish | 1 | 0 | evento **perdido** |
| publica, banco recusa (CHECK) | 0 | 1 | evento **fantasma** |
| publica dentro do `BEGIN`, conexão morre antes do `COMMIT` | 0 | 1 | fantasma: o `ROLLBACK` não alcança o broker |

O terceiro é o que engana: colocar o publish "dentro da transação" parece atômico, mas a transação é só do Postgres.

## 2. A solução: o evento vira uma linha

```
 aplicacao                         Postgres                              relay                    RabbitMQ
 ---------                         --------                              -----                    --------
 BEGIN
   INSERT pedidos      ------->    pedidos
   INSERT outbox       ------->    outbox (publicado_em NULL)
 COMMIT  (tudo ou nada)
                                                                  BEGIN
                                   outbox  <-- SELECT ... FOR UPDATE SKIP LOCKED
                                                                  publish(messageId = outbox.id) -->  exchange -> fila
                                                                  waitForConfirms  <------------  confirm
                                   outbox  <-- UPDATE publicado_em
                                                                  COMMIT
```

A escrita de negócio e o evento são **uma escrita só**, no mesmo banco. A publicação vira um problema
separado, assíncrono e repetível. `sql/01_setup.sql` tem `criar_pedido` e `pagar_pedido` fazendo isso
dentro de uma função plpgsql (uma função é sempre atômica).

`02_outbox.js`:

| Passo | O que mostra |
|---|---|
| `criar_pedido(2, -5)` falha | pedido e evento somem juntos. Sem fantasma. |
| relay roda | publica, confirma, marca `publicado_em` |
| relay cai entre o confirm e o `COMMIT` | as 3 linhas continuam pendentes; a 2ª rodada republica: **6 mensagens para 3 eventos** |
| consumidor com inbox | `{"processada":3,"duplicada":3}`, 3 efeitos |

**Outbox é at-least-once.** Ele elimina perda e fantasma, mas cria duplicata. Não existe como evitar: entre
"o broker confirmou" e "o banco marcou" sempre há uma janela. Por isso o `messageId` é o `outbox.id`
(estável entre tentativas) e o consumidor deduplica pela tabela `inbox`. Outbox no produtor + inbox no
consumidor = efeito exatamente uma vez.

## 3. Vários relays ao mesmo tempo

`03_relays_concorrentes.js`, 4 relays, 2000 eventos, lotes de 50 (nesta máquina):

| Modo | Tempo | Por relay | Na fila | Ids duplicados |
|---|---|---|---|---|
| sem lock | 128ms | 1800/1800/1750/1750 | **7100** | 1950 |
| `FOR UPDATE` | 79ms | **1000/0/1000/0** (qual relay zera varia) | 2000 | 0 |
| `FOR UPDATE SKIP LOCKED` | 38ms | 500/500/500/500 | 2000 | 0 |

- **Sem lock**: em `READ COMMITTED` todos leem as mesmas linhas pendentes. Cada linha sai ~3,5 vezes.
  E de vez em quando (1 em ~5 execuções aqui) dois `UPDATE ... WHERE id = ANY(...)` de lotes sobrepostos
  travam as mesmas linhas em ordens diferentes: `deadlock detected` (40P01), rollback, e o lote é
  republicado. A lição conta os deadlocks em vez de quebrar.
- **`FOR UPDATE`**: o comportamento surpreendente. O relay que esperou o lock, quando é liberado, **reavalia
  o `WHERE`** sobre a versão mais nova da linha (EvalPlanQual no nó `LockRows`), vê `publicado_em`
  preenchido e descarta. O `Limit` acima pede a próxima linha do snapshot antigo, que a essa altura já está
  travada pelo próximo lote do relay vencedor. Espera de novo, descarta de novo. Dois relays passaram a
  execução inteira perseguindo os outros e publicaram **0**. Sem duplicata, mas sem paralelismo.
  (Isolado com `EXPLAIN ANALYZE`: o `LockRows` fica ~300ms esperando e devolve as linhas seguintes.)
- **`SKIP LOCKED`**: cada relay pula o que está travado e pega o próximo lote. Divisão perfeita, sem espera.

### Ordem por agregado

`SKIP LOCKED` paraleliza, e paralelizar quebra ordem. Com `pedido.criado` e `pedido.pago` do mesmo pedido
e um relay lento segurando o primeiro:

| Modo | Fila |
|---|---|
| `pulando` | `pedido.pago -> pedido.criado` |
| `ordenado` | `pedido.criado -> pedido.pago` |

O modo `ordenado` (`lib.js`, `SELECAO.ordenado`) só seleciona um evento se não houver evento **anterior
pendente do mesmo agregado**. O relay rápido não acha nada elegível e volta depois.

Custo: no máximo um evento por agregado por lote. Um pedido com 1000 eventos leva 1000 rodadas.
Alternativas que vale testar:

| Estratégia | Ordem | Paralelismo |
|---|---|---|
| um relay só (leader election / `pg_try_advisory_lock`) | global por commit… quase (seção 4) | nenhum |
| `NOT EXISTS` anterior pendente (esta POC) | por agregado | entre agregados |
| `pg_try_advisory_xact_lock(agregado_id)` e o relay pega todos os eventos do agregado | por agregado | entre agregados, lotes maiores |
| partição fixa: relay N pega `agregado_id % K = N` | por agregado | K relays |

E ordem no relay não basta: o consumidor também precisa de `prefetch`/concorrência compatível, senão
desordena do outro lado.

## 4. O bug do cursor: `WHERE id > ultimo_id`

Relays ingênuos guardam "o último id publicado" e buscam `id > cursor`. Parece óbvio porque `id` é
`bigserial`. `04_cursor_por_id.js`:

```
T1  BEGIN; criar_pedido(1)    -> nextval = 1   (sem COMMIT)
T2  criar_pedido(2); COMMIT   -> nextval = 2
relay: id > 0   -> ve so o 2 (o 1 ainda e invisivel). cursor = 2
T1  COMMIT
relay: id > 2   -> nada.  O evento 1 nunca sera publicado.
```

A sequence é **não transacional**: `nextval` entrega números na ordem em que é chamado, mas as linhas
ficam visíveis na ordem do `COMMIT`. Sob concorrência, essas ordens divergem.

Correções:

1. Selecionar por estado (`publicado_em IS NULL`), como esta POC. Nada se perde, mas a fila recebe `2, 1`:
   **ordem global por id não existe**.
2. Se precisar de cursor (ex.: ler a outbox de uma réplica), só avançar até o horizonte de transações em
   aberto: gravar `pg_current_xact_id()` na linha e ler apenas `xid < pg_snapshot_xmin(pg_current_snapshot())`.
3. CDC pelo WAL (Debezium, logical replication): o WAL está na ordem de commit, então o problema some.

## 5. Broker fora do ar

`05_broker_fora.js` congela o RabbitMQ com `docker pause` (o pior caso: TCP aceita, ninguém responde).

| Momento | Observado |
|---|---|
| relay publica 3 eventos | sem confirm em 1500ms, `ROLLBACK`, 3 pendentes |
| app cria pedidos 4 e 5 | **4ms**, pendentes 5. A escrita só depende do Postgres |
| `docker unpause`, relay drena | publicou 5 |
| fila | **8 mensagens** `[1,2,3,1,2,3,4,5]` |
| consumidor | `{"processada":5,"duplicada":3}` |

Duas lições:

- **Disponibilidade**: sem outbox, broker fora = checkout fora. Com outbox, o broker vira dependência
  assíncrona; a outbox acumula e drena depois.
- **Timeout é "não sei"**: os 3 publishes estavam no buffer do socket. Quando o broker voltou, ele os
  processou. O relay já tinha desistido e republicou. Mesma lição de `retries-falhas-parciais`, agora entre
  relay e broker. Sem `timeoutMs`, `waitForConfirms` esperaria para sempre **segurando a transação e os
  locks das linhas** abertos.

## 6. Como o relay acorda: polling vs LISTEN/NOTIFY

`06_listen_notify.js`. Um trigger `AFTER INSERT ... FOR EACH STATEMENT` chama `pg_notify('outbox', '')`.

| Fato | Observado |
|---|---|
| 3 inserts sem `COMMIT` | 0 avisos |
| `COMMIT` | **1** aviso: notificações com mesmo canal e payload na mesma transação são fundidas |
| insert + `ROLLBACK` | nenhum aviso |

NOTIFY é transacional: o relay nunca acorda para uma linha que ainda não consegue ver.

Latência `publicado_em - criado_em`, 30 pedidos chegando a cada 20–80ms:

| Estratégia | Média | Pior |
|---|---|---|
| polling 1000ms | 621ms | 1013ms |
| polling 100ms | 51ms | 111ms |
| LISTEN/NOTIFY | **6ms** | 8ms |

Polling a 100ms custa ~10 queries/s por relay mesmo com a outbox vazia. NOTIFY só acorda quando há
trabalho, mas:

- aviso enviado enquanto o ouvinte estava desconectado **se perde**. Mantenha polling lento de reserva.
- o `COMMIT` de toda transação que notificou passa por um lock global da fila de notificações. Em
  throughput alto de escrita, isso serializa commits. Meça antes de adotar.
- `LISTEN` exige conexão de sessão: não funciona atrás de PgBouncer em modo transaction.

---

## 7. Decisões de design desta implementação

| Decisão | Por quê | Trade-off |
|---|---|---|
| marcar `publicado_em` em vez de `DELETE` | auditoria, reprocessamento, mostrar latência | tabela cresce: precisa de job de limpeza (ou particionar por dia e `DROP PARTITION`) |
| índice parcial `WHERE publicado_em IS NULL` | o relay só lê pendentes; o índice fica do tamanho do backlog, não do histórico | cada `UPDATE` gera tupla morta: autovacuum agressivo na outbox |
| publish com a transação do relay aberta | simples, o lock da linha é a "posse" do evento | rede lenta segura lock e conexão. Alternativa: lease (`UPDATE ... SET travado_ate = now() + 30s RETURNING`), publicar fora da transação |
| `messageId = outbox.id` | id estável entre retries; base da dedup no consumidor | o consumidor precisa da inbox |
| `payload` montado na hora da escrita | o evento descreve o estado no momento do fato | mudar o schema do evento exige versionamento |

## 8. Polling na outbox vs CDC (Debezium)

| | Relay por polling (esta POC) | CDC lendo o WAL |
|---|---|---|
| Infra | nenhuma além do app | Kafka Connect + Debezium, slot de replicação |
| Ordem | por agregado, com cuidado (seções 3 e 4) | ordem de commit, de graça |
| Latência | intervalo de polling ou NOTIFY | ~ms |
| Carga no banco | queries de polling + `UPDATE` + vacuum | leitura do WAL; slot parado **retém WAL e enche o disco** |
| Garantia | at-least-once | at-least-once |

Nenhum dos dois entrega exactly-once ao consumidor. A inbox continua obrigatória.

## 9. Perguntas para responder sem olhar

1. Por que publicar dentro do `BEGIN`/`COMMIT` não resolve o dual write?
2. Em que janela exata o outbox gera duplicata? Dá para fechá-la?
3. Por que `FOR UPDATE` sem `SKIP LOCKED` fez dois relays publicarem 0, sem erro e sem duplicata?
4. Por que `WHERE id > cursor` perde eventos com `bigserial`? O mesmo vale para `criado_em > cursor`?
5. Um `waitForConfirms` sem timeout com o broker congelado: o que fica preso no Postgres?
6. Se o relay usar NOTIFY e cair por 10s, o que acontece com os eventos criados nesse período?
