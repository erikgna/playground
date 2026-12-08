# 7. Harness engineering e frameworks: o que eles fazem por você

Pré-requisitos: lições [1](01-react.md) e [5](05-architectures.md), e o tópico [6](../ai-engineer/06-agents.md) do AI Engineer (o loop e o Tool Runner). Código da lição: [`07-harness/harness.ts`](07-harness/harness.ts)

Roadmap: *AI Agents 101 → What is Harness Engineering?*, *Building Agents → LLM Native Function Calling* e *Building Using Frameworks* (LangChain, LangGraph, Haystack, LlamaIndex, CrewAI, AutoGen, smolagents, Agno).

## A ideia em uma frase

O **harness** é tudo em volta do modelo: o loop, as ferramentas, quando parar, onde guardar o estado, como retomar depois de uma queda, quem aprova o quê. Um framework é um harness pronto. Para escolher um (ou nenhum), construa um pequeno e veja o que cada peça custa.

> Analogia: o modelo é o motor. O harness é o resto do carro: câmbio, freio, painel, cinto. Um motor ótimo num carro sem freio não é um carro bom. Frameworks são carros montados: você escolhe pelo que precisa, não pela marca do motor.

```
                         ┌──────────────── harness ─────────────────┐
 tarefa ──▶ contexto ──▶ │ modelo ─▶ tool_use? ─▶ permissão? ─▶ rodar │ ──▶ resposta
            (lição 4)    │   ▲                        │ (lição 10)  │ │
                         │   └──── resultado ◀────────┴─────────────┘ │
                         │ limites · retry · checkpoint · trace       │
                         └──────────── (lições 1, 6, 7, 9) ───────────┘
```

---

## 7.1 As peças de um harness

| Peça | Pergunta que responde | Onde foi visto |
|---|---|---|
| **Loop** | Quando chamar o modelo de novo? | Tópico 6 do AI Engineer, lição 1 |
| **Ferramentas** | O que o modelo pode fazer, com que interface? | Lição 3 |
| **Contexto** | O que entra no prompt a cada passo? | Lição 4, tópico 5 |
| **Limites** | Quando parar (passos, tokens, erros seguidos, tempo)? | Tópico 6 |
| **Erros e retry** | O que fazer com 429, 529, ferramenta que falhou? | Lição 1 |
| **Estado e retomada** | Se o processo cair no passo 7, recomeça do zero? | **Esta lição** |
| **Aprovação humana** | Quem autoriza uma ação perigosa, e o processo espera como? | **Esta lição**, lição 10 |
| **Observabilidade** | O que aconteceu em cada passo, quanto custou? | Lição 9 |

"Harness engineering" é o nome para trabalhar nessas peças como engenharia, não como detalhe. Num agente de código como o Claude Code, a maior parte do comportamento que você percebe vem do harness (quais ferramentas existem, como os resultados são cortados, quando o contexto é compactado), não só do modelo.

---

## 7.2 Um mini-LangGraph em ~100 linhas

O código implementa as quatro ideias centrais do [LangGraph](https://langchain-ai.github.io/langgraph/), sem ele:

| Ideia | No código | Para quê |
|---|---|---|
| **Nó** | `node("modelo", async (estado) => mudanças)` | Um passo com entrada e saída claras |
| **Aresta** (fixa ou condicional) | `edge("modelo", s => tem tool_use ? "ferramentas" : FIM)` | O fluxo é dado, não um `while` escondido |
| **Checkpoint** | O estado inteiro vai para `checkpoints/t1.json` depois de **cada** nó | Retomar de onde parou |
| **Interrupt** | `interruptBefore("ferramentas", precisaDeAprovacao)` | Parar, salvar e **sair do processo** até alguém aprovar |

`npm run desenhar` imprime o grafo do agente em Mermaid:

```mermaid
graph TD
  inicio([início]) --> modelo
  modelo -. "tool_use?" .-> ferramentas
  modelo -. "senão" .-> fim([fim])
  ferramentas --> modelo
```

### O fluxo de aprovação, sem processo parado

```sh
npm run grafo -- "escreva pendencias.md com as tarefas em aberto"
#   pede ler(...) ... pede escrever(pendencias.md)
#   ⏸ interrompido antes de "ferramentas": aguardando aprovação
#   (o processo TERMINA. O estado está no disco.)

npm run estado          # o que está pendente, em que nó parou
npm run retomar -- sim  # outro processo, minutos ou dias depois, continua dali
```

A diferença para um `readline` perguntando "aprova? (s/n)" é que **nada fica esperando na memória**. Num servidor, o pedido de aprovação vira uma notificação; quem aprova pode estar em outro dispositivo, amanhã.

### O checkpoint atômico

`save()` escreve em `t1.json.tmp` e depois faz `rename`. O `rename` no mesmo disco é atômico: se o processo morrer no meio da escrita, o checkpoint antigo continua inteiro. Escrever direto em `t1.json` poderia deixar um JSON pela metade, e aí nem o estado antigo serve.

### O que o checkpoint NÃO resolve

`npm run simular` (sem API) roda um grafo de brinquedo `buscar → enviar → registrar` e mata o processo **depois** de enviar e **antes** de salvar:

```
── SEM chave de idempotência ──
💥 processo morreu depois do nó "enviar" (antes de salvar)
↻ retomando a thread toy no nó "enviar" (1 nós já rodados)
status: fim | nós: buscar → enviar → registrar | e-mails na caixa de saída: 2

── COM chave de idempotência ──
...                                                  e-mails na caixa de saída: 1
```

O checkpoint garante que o trabalho **continua**. Não garante que cada efeito aconteça **uma vez só**: entre "o e-mail saiu" e "o disco soube" sempre existe um instante. A solução é na ferramenta: uma **chave de idempotência** que o servidor de e-mail lembra. Todo framework com checkpoint (LangGraph, Temporal, os workflows duráveis) tem esse mesmo limite.

---

## 7.3 O Tool Runner do SDK

O SDK da Anthropic traz um harness pequeno: `client.beta.messages.toolRunner` com ferramentas definidas por `betaZodTool`. Você escreve só as ferramentas; ele faz o loop. `npm run runner` roda o mesmo agente nele.

`npm run espiar` (sem API) põe o runner na frente de um **servidor falso** e mostra o que ele manda de verdade:

```
pedido 1: POST /v1/messages
  anthropic-beta: message-threads-2026-08-12 | x-stainless-helper: BetaToolRunner, message-thread
  thread: {"type":"create"}
  1 mensagem(ns) | system/tools enviados? sim (listar, ler, escrever)

pedido 2: POST /v1/messages
  thread: {"type":"continue","previous_message_id":"msg_1"}
  1 mensagem(ns) | system/tools enviados? não
  última mensagem (user): [{"type":"tool_result","tool_use_id":"toolu_1",
     "content":"Error: ENOENT: no such file or directory, open '/Users/.../workspace/nao-existe.md'","is_error":true},
     {"type":"tool_result","tool_use_id":"toolu_2","content":"bugs.txt\nreuniao.md"}]
```

Três coisas que a documentação não deixa óbvias e o teste mostra:

1. **O runner usa *message threads* (beta) por padrão.** No 2º pedido ele não reenvia o histórico, nem o system, nem as ferramentas: só os `tool_result` novos e o id da resposta anterior. O servidor guarda a conversa por alguns minutos. Isso deixa cada pedido pequeno. Se o servidor não achar mais a thread, o SDK reenvia a conversa inteira da cópia que guarda **em memória**: se o processo cair, essa cópia se perde.
2. **Um `throw` dentro de `run` vira `is_error: true`** com a mensagem do erro. O agente não cai, que é o que você quer. Mas a mensagem vai **inteira** para o modelo: aqui, o caminho absoluto do seu disco (`/Users/.../workspace`). Trate os erros na ferramenta e devolva uma mensagem que você escolheu (lição 3).
3. **As duas chamadas paralelas voltam numa mensagem só**, como deve ser.

A comparação geral entre o seu loop, o Tool Runner e o Claude Agent SDK está no [tópico 6.6](../ai-engineer/06-agents.md) do AI Engineer. O que importa aqui é o que o runner **não** tem, comparado ao mini-grafo:

| | Tool Runner | Mini-grafo |
|---|---|---|
| Checkpoint em disco / retomar depois de um crash | Não (só a cópia em memória) | Sim |
| Aprovação humana | Dentro do `run()` (o processo espera) | `interrupt` (o processo sai) |

---

## 7.4 O mapa dos frameworks

Não rodamos todos (cada um mereceria uma lição). O que vale saber para escolher:

| Framework | O que ele é, na prática | Peça principal que entrega |
|---|---|---|
| **LangChain** | Biblioteca de componentes (modelos, prompts, retrievers, ferramentas) com interface comum | Trocar de provedor e de vector store sem reescrever |
| **LangGraph** | Grafo de estados (o que construímos acima), da equipe do LangChain | Checkpoint, interrupt, retomada, multi-agente como grafo |
| **LlamaIndex** | Focado em dados: ingestão, índices, RAG, "query engines" e agentes sobre eles | RAG pronto (lições 4 e 5) |
| **Haystack** | Pipelines de componentes, forte em busca e RAG | Pipelines declarativos e testáveis |
| **CrewAI** | Agentes com "papéis" e "tarefas" que colaboram | Multi-agente com pouca configuração (lição 6) |
| **AutoGen** (Microsoft) | Agentes que conversam entre si por mensagens | Conversas multi-agente, human-in-the-loop |
| **smolagents** (Hugging Face) | Agentes pequenos; o modo principal é o modelo **escrever código Python** como ação, em vez de JSON | "Code as action", poucos conceitos |
| **Agno** | Framework leve para agentes com memória, conhecimento e ferramentas | Montagem rápida de agentes com memória |
| **Claude Agent SDK** | O harness do Claude Code como biblioteca: ferramentas de arquivo, bash, busca, subagentes, permissões | Agente de código/arquivos pronto |
| **Managed Agents** (Anthropic) | O loop **e** o sandbox rodam na Anthropic; você manda mensagens para uma sessão | Não hospedar nada; sessões longas |

E as APIs de "function calling" dos provedores, que o roadmap lista, são a mesma ideia com formatos diferentes: **Anthropic tool use** (`tools` + blocos `tool_use`/`tool_result`), **OpenAI function calling** (na Responses API; a antiga **Assistants API** guardava threads e runs no servidor e foi descontinuada pela OpenAI em favor da Responses API), **Gemini function calling** (`functionDeclarations` + `functionCall`/`functionResponse`). O loop por cima é o mesmo da lição 1.

### Como escolher

1. **Comece sem framework** (o loop do tópico 6 ou o Tool Runner). Você vai entender o que falta.
2. Quando faltar **uma peça específica** (retomada, aprovação assíncrona, RAG com 10 fontes), procure o framework que entrega **essa** peça.
3. Antes de adotar, faça o que a lição fez com o Tool Runner: **rode contra uma API falsa e veja o que ele manda.** Quantas chamadas por passo? Ele reescreve seus prompts? Onde guarda o estado?

---

## Rodando o código

```sh
cd 07-harness
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
```

```sh
npm run desenhar                            # sem API
npm run simular                             # sem API
npm run espiar                              # sem API
npm run grafo                               # para antes de escrever
npm run estado                              # sem API
npm run retomar -- sim
CAIR_EM=3 npm run grafo                     # morre no 3º nó
npm run retomar
APROVAR=nao npm run runner
```

## Experimente

1. Rode `npm run grafo`, depois `npm run retomar -- nao`. O que o modelo faz quando a escrita é negada? Ele tenta de novo (e é interrompido de novo)?
2. Rode `CAIR_EM=2 npm run grafo` e `npm run retomar`. O nó `modelo` roda de novo? Quanto isso custou a mais? (Dica: a chamada ao modelo é um "efeito" caro e não idempotente.)
3. Edite `checkpoints/t1.json` à mão enquanto o grafo está interrompido: troque o conteúdo que o modelo quer escrever. Depois `retomar -- sim`. O que isso diz sobre "aprovar o quê, exatamente"?
4. No `spy`, faça a 1ª resposta falsa pedir uma ferramenta que não existe (`"name": "apagar"`). O que o runner devolve ao modelo?
5. Adicione ao mini-grafo um nó `revisar` entre `modelo` e `fim` que chama o Haiku para conferir a resposta (lição 5). Quantas linhas mudaram?
6. Escolha um framework da tabela e reescreva o agente nele. Depois rode contra o servidor falso do `spy` (troque o `baseURL`) e conte os pedidos.

## Resumo

- **Harness = tudo em volta do modelo:** loop, ferramentas, contexto, limites, retry, estado, aprovação, observabilidade.
- **Um grafo de estados** (nó, aresta, checkpoint, interrupt) dá retomada e aprovação **sem processo parado**.
- **Checkpoint atômico** (tmp + rename). E checkpoint **não** impede efeito duplicado: isso é chave de idempotência na ferramenta.
- **O Tool Runner** faz o loop, usa message threads, transforma `throw` em `is_error` (com a mensagem inteira), e guarda o histórico só em memória.
- **Frameworks são harnesses prontos.** Comece sem; adote quando faltar uma peça específica; antes, veja o que ele manda de verdade.
