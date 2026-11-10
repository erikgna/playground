# ADR-001: Como entregar notificações

- **Status:** Aceito
- **Data:** 2026-10-22
- **Design completo:** [README.md](README.md) (tem glossário no fim)

> ADR = registro de uma decisão: o que escolhemos, por quê, e o que descartamos.

## O problema

Hoje cada produto chama o provedor (e-mail, SMS, push) direto. Resultado:

- Provedor lento deixa o produto lento.
- Mensagens se perdem quando o provedor falha.
- Mensagens chegam duplicadas quando o produto tenta de novo.
- Não há um lugar único para preferências e status.

**O que a solução precisa garantir:**

1. Nada aceito se perde.
2. Nada é enviado duas vezes por culpa nossa.
3. Código de login chega em até 5 s, mesmo durante campanha grande.
4. Aguenta 1.000 envios/s (picos de 5.000).
5. Um time pequeno consegue operar.

O provedor é externo, então "exatamente uma vez" é impossível. A pergunta real é:
**onde guardar a verdade, e como tornar a repetição inofensiva?**

## A decisão

1. **O banco (PostgreSQL) guarda a verdade.** Pedido, entregas e eventos são gravados juntos.
2. **Eventos saem pela outbox.** Gravamos o evento numa tabela do banco. Um programa lê essa tabela,
   publica na fila e só depois marca como publicado.
3. **RabbitMQ transporta.** Uma fila por canal e urgência, com filas de espera para tentar de novo e
   fila de erros (DLQ).
4. **Toda etapa sabe ignorar repetição:**
   - API: etiqueta única por pedido.
   - Roteador: uma entrega por canal, no máximo.
   - Entregador: só pega a tarefa se ninguém pegou antes.
   - Webhook: cada aviso do provedor conta uma vez só.
   - Provedor: recebe nossa etiqueta, quando aceita.
5. **Mensagens na fila levam só o id.** Quem recebe lê o estado atual no banco. Mensagem velha não
   estraga dado novo.
6. **3 programas e 1 banco:** API, distribuidor e entregadores.

## Alternativas descartadas

### A. Continuar chamando o provedor direto (com retry)
Não resolve lentidão, perda, prioridade nem preferências.

### B. Gravar no banco e depois publicar na fila
Se cair entre os dois passos, ou o evento some, ou aparece um evento sem dado. Já provado na POC
`postgres/transactional-outbox`.

### C. Kafka
- **Bom em:** reler histórico, volume altíssimo, ordem.
- **Descartado:** não precisamos disso. Tentar de novo com espera e separar urgência dariam muito
  trabalho manual. O RabbitMQ já faz isso pronto.
- **Reconsiderar se:** outros times precisarem reler o histórico, ou o volume passar de 50 mil/s.

### D. SQS/SNS (filas da AWS)
- **Bom em:** zero manutenção, escala sozinho.
- **Descartado:** espera máxima de 15 min (precisamos de 1 h). Ambiente local não se comporta igual
  ao real.
- **Reconsiderar se:** manter o RabbitMQ ficar caro demais.

### E. Usar só o banco como fila
- **Bom em:** um sistema a menos.
- **Descartado:** 5.000 consultas por segundo sobrecarregariam o banco. Teríamos que reinventar uma fila.
- **Usado em parte:** o agendamento funciona assim, porque o volume é baixo e precisa ser cancelável.

### F. Motor de workflow (Temporal, Step Functions)
Pesado demais para um fluxo de 2 etapas. Step Functions custaria mais que banco + fila juntos.

### G. Microsserviços, cada um com seu banco
Um pedido simples viraria uma coordenação entre vários serviços. O time e o volume não justificam.
- **Reconsiderar se:** times diferentes passarem a cuidar de partes diferentes.

### H. Plugin de mensagem atrasada do RabbitMQ
A mensagem fica em um só servidor, não dá para cancelar nem consultar.

### I. Garantir ordem por usuário
Trava o paralelismo. Nada hoje precisa de ordem.

## Consequências

**Boas**

- A fila pode cair inteira: o banco guarda tudo e reenvia depois.
- Toda repetição é barrada por uma regra simples no banco, fácil de testar.
- Login e marketing não brigam por espaço.
- O time já conhece todas as ferramentas.

**Ruins (e como lidamos)**

| Problema | O que fazemos |
|---|---|
| Dois sistemas para cuidar (banco + fila) | Ambos gerenciados pela AWS; alarmes |
| Outbox adiciona 0,05–0,2 s | Cabe nos 5 s; um "aviso" acorda o leitor na hora |
| Banco pode virar gargalo | Gravações em lote, tabelas divididas por mês, cópia para leitura |
| ~21 filas para monitorar | Criadas pelo código; painel automático |
| Provedor sem etiqueta pode duplicar após timeout | Aceito e medido |
| 3 programas usam as mesmas tabelas | Mudanças no banco sempre em etapas |

## Quando rever esta decisão

- Volume acima de 20 mil envios/s, ou banco acima de 60% de CPU por uma semana.
- Alguém precisar reler o histórico de eventos (sinal para Kafka).
- Algum caso de uso exigir ordem.
- Fila da AWS ficar mais barata que manter o RabbitMQ.
