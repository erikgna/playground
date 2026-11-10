# Transactional outbox

Como salvar no banco **e** avisar outros sistemas, sem perder nem inventar avisos.

> Antes, faça `postgres/retries-falhas-parciais` e `rabbitmq/ack-retry-dlq`.

Usa: PostgreSQL 16, RabbitMQ 4.1, Node 24.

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

Cada script começa do zero. Pode rodar em qualquer ordem.

---

## O problema: gravar em 2 lugares

Ao criar um pedido, você quer:

1. salvar o pedido no **banco**
2. publicar "pedido criado" na **fila** (RabbitMQ)

São dois sistemas diferentes. Não existe uma transação que cubra os dois.

| O que aconteceu | Banco | Fila | Problema |
|---|---|---|---|
| Salvou, caiu antes de publicar | 1 pedido | 0 | Aviso **perdido** |
| Publicou, banco recusou | 0 | 1 | Aviso **fantasma** |
| Publicou dentro do `BEGIN`, caiu antes do `COMMIT` | 0 | 1 | Fantasma de novo |

O último engana: parece seguro, mas o `ROLLBACK` só desfaz o banco, não a fila.

---

## A solução: o aviso vira uma linha no banco

```
App:     BEGIN
           salva o pedido
           salva o aviso na tabela "outbox"
         COMMIT   ← os dois juntos, ou nenhum

Relay:   lê os avisos pendentes da outbox
         publica na fila
         marca como publicado
```

- Pedido e aviso ficam no **mesmo banco**, na **mesma transação**. Tudo ou nada.
- Um processo separado (o **relay**) leva os avisos para a fila.

### Pode duplicar

Se o relay cair **depois** de publicar e **antes** de marcar, ele publica de novo.

**Outbox nunca perde, mas pode repetir.** Por isso quem recebe usa um **inbox** (lista de mensagens já tratadas) para ignorar repetidas.

> Outbox (quem envia) + inbox (quem recebe) = cada aviso tem efeito **uma vez só**.

---

## Vários relays ao mesmo tempo

4 relays, 2000 avisos:

| Jeito de ler | Tempo | Cada relay publicou | Na fila |
|---|---|---|---|
| Sem trava | 128ms | ~1800 cada | **7100** (muita repetição) |
| `FOR UPDATE` | 79ms | 1000 / 0 / 1000 / 0 | 2000 |
| `FOR UPDATE SKIP LOCKED` | 38ms | 500 cada | 2000 |

- **Sem trava**: todos pegam as mesmas linhas. Tudo repetido.
- **`FOR UPDATE`**: sem repetição, mas dois relays ficaram só esperando e não fizeram nada.
- **`SKIP LOCKED`**: cada um pula o que outro já pegou. Divisão perfeita.

### Ordem

Dividir o trabalho pode bagunçar a ordem: "pedido pago" pode sair antes de "pedido criado".

O modo `ordenado` (em `lib.js`) só pega um aviso se não houver um aviso **mais antigo do mesmo pedido** esperando. Assim a ordem fica certa **por pedido**.

---

## Armadilha: "pegar tudo com id maior que o último"

Parece lógico guardar o último id publicado e buscar `id > ultimo`. Mas:

```
T1: começa, pega id 1 (sem COMMIT ainda)
T2: pega id 2, COMMIT
relay: vê só o 2. Guarda "último = 2"
T1: COMMIT
relay: busca id > 2. Nunca vê o 1. Perdido para sempre.
```

O id é dado na ordem de **chegada**, mas a linha aparece na ordem do **COMMIT**. Essas ordens podem ser diferentes.

Solução: buscar por estado (`publicado_em IS NULL`), como esta POC faz.

---

## Fila fora do ar

`05_broker_fora.js` congela o RabbitMQ.

| Momento | O que acontece |
|---|---|
| Relay tenta publicar | Não recebe resposta. Desiste e desfaz |
| App cria novos pedidos | **Funciona normal** (só depende do banco) |
| Fila volta | Relay publica tudo que acumulou |
| Resultado | 8 mensagens para 5 avisos (3 repetidas) |

Duas lições:
- **A fila fora do ar não derruba o app.** Os avisos esperam na outbox.
- **Sem resposta = "não sei"**. As 3 primeiras tinham chegado. O relay mandou de novo. Por isso o inbox é obrigatório.

---

## Como o relay sabe que tem trabalho?

| Jeito | Demora média |
|---|---|
| Olhar a cada 1s | 621ms |
| Olhar a cada 100ms | 51ms |
| `LISTEN/NOTIFY` (o banco avisa) | **6ms** |

`NOTIFY` só avisa depois do `COMMIT`. Mas se o relay estiver desconectado na hora, o aviso se perde. Então mantenha também um "olhar de vez em quando" de reserva.

---

## Decisões desta POC

| Decisão | Por quê |
|---|---|
| Marcar `publicado_em` em vez de apagar | Dá para ver o histórico. Precisa de limpeza de tempos em tempos |
| Índice só nas linhas pendentes | O índice fica pequeno |
| `messageId` = id da outbox | O mesmo id em toda tentativa. O inbox usa isso |

---

## Perguntas para testar

1. Por que publicar dentro do `BEGIN`/`COMMIT` não resolve?
2. Em que momento exato a outbox gera repetição?
3. Por que `id > ultimo` perde avisos?
4. Se o relay usar só `NOTIFY` e cair por 10s, o que acontece com os avisos criados nesse tempo?
