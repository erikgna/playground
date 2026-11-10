# RabbitMQ: ack, retry e DLQ (explicado de forma simples)

Esta POC mostra, na prática, como não perder mensagens no RabbitMQ.

Usa: RabbitMQ 4.1 (Docker), Node 22+ e a biblioteca `amqplib`.

---

## 1. Os conceitos em 1 minuto

Pense no RabbitMQ como uma **agência dos correios**.

| Termo | O que é | Nos correios |
|---|---|---|
| **Mensagem** | Um pedaço de dado (ex.: "pedido 42") | A carta |
| **Publisher** | Quem envia a mensagem | Quem posta a carta |
| **Broker** | O RabbitMQ em si | A agência |
| **Exchange** | Decide para qual fila a mensagem vai | O separador de cartas |
| **Fila (queue)** | Onde a mensagem espera | A caixa postal |
| **Consumidor** | Quem lê e processa a mensagem | O destinatário |
| **Canal (channel)** | Uma "linha" de conversa com o broker | Um guichê |

```
publisher --> exchange --> fila --> consumidor
```

### O que é "ack"?

**Ack** = "recebi e terminei, pode apagar".

Existem **dois** acks:

| Ack | Quem manda | Quer dizer |
|---|---|---|
| **Publisher confirm** | Broker → publisher | "Guardei sua mensagem" |
| **Consumer ack** | Consumidor → broker | "Processei, pode apagar" |

Enquanto o consumidor não dá ack, a mensagem fica **reservada** para ele.
Se ele cair, a mensagem **volta para a fila**. Assim nada se perde.

### Outros termos

- **Nack**: "não consegui processar". Dá para pedir que ela volte para a fila ou não.
- **Retry**: tentar de novo depois de uma falha.
- **DLQ (dead-letter queue)**: a "fila das mensagens que deram problema". Fica guardada para alguém olhar.
- **DLX (dead-letter exchange)**: o caminho que leva a mensagem até a DLQ.
- **TTL**: tempo de validade. Passou do tempo, a mensagem sai da fila.
- **Prefetch**: quantas mensagens um consumidor pode pegar de uma vez, sem ter terminado.

---

## 2. Ack (lição 01)

### Ack automático x ack manual

| Modo | Quando o broker apaga | Se o consumidor cair |
|---|---|---|
| Automático (`noAck: true`) | Assim que **envia** | Mensagem **perdida** |
| Manual | Quando recebe o **ack** | Mensagem **volta** para a fila |

No teste: 5 mensagens, o consumidor caiu na 2ª.
- Automático: fila ficou com **0**. Perdemos 4.
- Manual: fila ficou com **4**. Nada perdido.

### Erros comuns com ack

| Erro | Resultado |
|---|---|
| Dar ack duas vezes | O broker fecha o canal. As outras mensagens desse canal voltam para a fila |
| Dar ack no canal errado | Confirma **outra** mensagem. Uma some sem ser processada |

Por quê? Cada mensagem recebe um número (1, 2, 3...) **dentro do seu canal**.
O ack manda só esse número. No canal errado, o número 1 é de outra mensagem.

**Regra:** dê ack **uma vez**, no **mesmo canal** que recebeu.

---

## 3. Prefetch e timeout (lição 02)

### Prefetch

20 mensagens, 2 consumidores (A chega um pouco antes de B):

| Prefetch | A pegou | B pegou | Tempo |
|---|---|---|---|
| Sem limite | **20** | 0 | 52ms |
| 1 | 10 | 10 | 538ms |
| 5 | 10 | 10 | 135ms |

- **Sem limite**, o primeiro consumidor pega tudo. Os outros ficam parados.
- **Prefetch = quantas coisas o consumidor faz ao mesmo tempo.** Prefetch 20 = 20 acessos ao banco juntos.
- Escolha um número que o seu banco aguente.

### Consumidor que trava

Se o consumidor travar e nunca der ack, a mensagem fica presa.
O **consumer timeout** resolve: passou do tempo, o broker devolve a mensagem para a fila.

Detalhe: o RabbitMQ só checa isso a cada 60s. Um timeout de 2s demorou **60s** para agir.
Por isso o `docker-compose.yml` baixa essa checagem para 1s.

---

## 4. Nack e DLQ (lição 03)

### Mensagem "veneno"

É uma mensagem que **sempre** falha. Se você der nack pedindo para voltar à fila:

| Tipo de fila | Em 1 segundo | Outras mensagens |
|---|---|---|
| classic | Veneno entregue **~6000 vezes** | **Travadas**. Nenhuma processada |
| quorum | Entregue 21 vezes, depois **apagada** | Processadas |

**Nunca use "volta para a fila" como retry.** Não tem espera nem limite.

### Nack sem voltar para a fila

| A fila tem DLX? | Resultado |
|---|---|
| Não | Mensagem **apagada** |
| Sim | Mensagem vai para a **DLQ** |

Na DLQ, o RabbitMQ adiciona o header `x-death`, que conta **por que** ela morreu e **quantas vezes**.

### Por que uma mensagem vai para a DLQ

| Motivo | Quando acontece |
|---|---|
| `rejected` | Nack sem voltar para a fila |
| `expired` | O TTL venceu |
| `maxlen` | A fila encheu (a mais velha sai) |
| `delivery_limit` | Foi entregue vezes demais (fila quorum) |

---

## 5. Retry com espera (lição 04)

Se uma API externa caiu, não adianta tentar de novo **na hora**. Melhor esperar um pouco.

O RabbitMQ não tem "entregue daqui a X segundos". O truque é:

1. Criar uma **fila de espera** sem consumidor, com TTL.
2. Quando o TTL vence, a mensagem **volta** para a fila de trabalho.

```
trabalho --falhou--> espera (200ms) --tempo acabou--> trabalho
                                                       |
                                    falhou demais ---> DLQ
```

### Duas formas de fazer

| | **A: o consumidor reenvia** | **B: o broker faz tudo** |
|---|---|---|
| Como | Publica na fila de espera e dá ack | Dá nack e o broker leva para a espera |
| Espera | Cresce: 200, 400, 800ms | Sempre igual: 300ms |
| Risco | Pode **duplicar** a mensagem se cair no meio | Nenhum |

- Use **A** se quiser esperas que crescem (o mais comum).
- Use **B** se uma espera fixa já basta.
- Nas duas: se o erro é **permanente** (ex.: cartão inválido), mande direto para a DLQ. Tentar de novo não vai resolver.

### Armadilha: TTL por mensagem

Coloquei numa fila só: uma mensagem de 2000ms e depois uma de 100ms.
As duas saíram em **2000ms**. O RabbitMQ só olha a **primeira** da fila.

**Solução:** uma fila de espera para cada tempo.

### Reprocessar a DLQ

A DLQ não é lixeira. Depois de corrigir o bug:

1. Veja quantas mensagens tem na DLQ.
2. Para cada uma: se o problema foi resolvido, mande de volta para o trabalho. Se não, deixe na DLQ.
3. Ao reenviar, **apague os headers que começam com `x-`**. Senão o histórico antigo confunde.

---

## 6. Fila quorum e limite de entregas (lição 05)

A **fila quorum** é a recomendada para dados importantes. Ela é copiada em vários servidores e **conta as entregas**.

| Teste | Resultado |
|---|---|
| Limite de 3 entregas | Na 4ª, vai para a DLQ |
| Consumidor cai 4 vezes | Também conta. Vai para a DLQ |
| DLQ não existe ainda | Mensagem **perdida** |
| Mesmo caso com `at-least-once` | O broker **segura** a mensagem até a DLQ existir |
| Sem limite configurado | Após 20 tentativas, **apagada sem aviso** |

**Regra:** sempre configure o limite e a DLQ você mesmo. Não confie no padrão.

---

## 7. Publisher confirm (lição 06)

O publisher também precisa saber se a mensagem chegou.

| Situação | O que o broker responde | O que aconteceu |
|---|---|---|
| Nenhuma fila recebe | **ack** | Mensagem jogada fora! |
| Mesmo caso, com `mandatory: true` | Avisa "sem rota" e depois ack | Agora você sabe |
| Fila cheia | **nack** | Recusada. Dá para tentar de novo |
| Exchange não existe | Erro e o canal fecha | Mensagem perdida |

**Atenção:** "ack" do broker quer dizer "recebi", não "entreguei a uma fila". Use `mandatory: true`.

### Quanto custa

Enviando 2000 mensagens:

| Forma | Tempo |
|---|---|
| Esperar confirmação de cada uma | ~820ms |
| Esperar a cada 100 | ~35ms |
| Não esperar | ~20ms (sem garantia) |

Confirmar em lote quase não custa nada.

---

## 8. Checklist para toda fila nova

1. Use **ack manual**.
2. Dê ack **uma vez**, no **mesmo canal**, **depois** de terminar o trabalho.
3. Defina um **prefetch** que o seu banco aguente.
4. Use **fila quorum** com limite de entregas e DLQ.
5. Toda fila tem **DLQ**, e a DLQ tem **alerta**.
6. Retry com **fila de espera**, nunca "volta para a fila".
7. Erro permanente vai **direto para a DLQ**.
8. O consumidor deve aguentar **mensagem duplicada** (processar 2x sem estragar nada).
9. Use **publisher confirm** + `mandatory`.
10. Tenha um passo a passo para **reprocessar a DLQ**.

---

## 9. Como rodar

Precisa de Docker e Node 22+.

```bash
cd rabbitmq/ack-retry-dlq
docker compose up -d
npm install
node 01_ack.js
```

- Painel web: http://localhost:15673 (usuário `guest`, senha `guest`).
- Cada lição limpa e recria suas próprias filas. Pode rodar quantas vezes quiser.
- O `docker-compose.yml` diminui alguns tempos internos do RabbitMQ para os testes rodarem rápido.
  Em produção, use os valores padrão.

| Arquivo | O que mostra |
|---|---|
| `lib.js` | Funções de apoio (conectar, publicar, contar) |
| `01_ack.js` | Consumidor caindo, ack duplo, ack no canal errado |
| `02_prefetch_timeout.js` | Prefetch e consumidor travado |
| `03_nack_dlq.js` | Mensagem veneno, nack e DLQ |
| `04_retry_backoff.js` | Retry com espera e reprocessar a DLQ |
| `05_quorum_delivery_limit.js` | Limite de entregas na fila quorum |
| `06_publisher_confirms.js` | Confirmação do publisher |

Para desligar:

```bash
docker compose down
```

---

## 10. Resumo rápido

1. Existem **dois acks**: o do broker (guardei) e o do consumidor (processei).
2. **Ack automático perde mensagens** se o consumidor cair.
3. **Ack no canal errado** confirma a mensagem errada.
4. **Sem prefetch**, um consumidor pega tudo.
5. **"Volta para a fila" não é retry.** Pode travar tudo.
6. **Retry com espera** = fila sem consumidor + TTL.
7. **Erro permanente** vai direto para a DLQ.
8. **Configure o limite de entregas** na fila quorum.
9. **Confirm não garante que chegou numa fila.** Use `mandatory`.
10. **DLQ precisa de alerta** e de um jeito de reprocessar.

---

## 11. Exercícios

Tente adivinhar o resultado **antes** de rodar:

1. Na lição 04 (forma A), derrube o processo entre reenviar e dar ack. Quantas cópias sobram?
2. Inverta: dê ack primeiro e depois reenvie. Caia no meio. O que se perde?
3. Na lição 03, use prefetch 10 e 3 consumidores com a mensagem veneno. A fila destrava?
4. Como esperar o tempo que uma API pede (ex.: `Retry-After`)? Qual forma (A ou B) permite isso?
