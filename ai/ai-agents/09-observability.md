# 9. Debugging e monitoramento: traces, spans e logs estruturados

Pré-requisitos: tópico [8](../ai-engineer/08-evals-safety.md) do AI Engineer (tracing básico) e a lição [8](08-testing.md). Código da lição: [`09-observability/obs.ts`](09-observability/obs.ts)

Roadmap: *Debugging and Monitoring* (logging estruturado e tracing; ferramentas LangSmith, Helicone, Langfuse, openllmetry).

## A ideia em uma frase

Um agente que deu a resposta errada, demorou 40 segundos ou custou US$ 2 não diz por quê. Um **trace** diz: é a árvore de tudo que aconteceu num pedido, com cada chamada ao modelo e cada ferramenta como um **span** (início, fim, atributos, erro). Construir um tracer à mão mostra o que LangSmith, Langfuse e companhia guardam, e por que o formato **OpenTelemetry** virou o padrão.

> Analogia: o trace é a nota fiscal detalhada de um pedido. Não diz só "total: R$ 87"; diz cada item, quanto custou e quanto tempo levou para sair da cozinha. Quando o cliente reclama da demora, você olha a nota e vê que foi a sobremesa.

```
trace 2c1dc712…  (5089 ms)
invoke_agent suporte               |████████████████████████████████████████|  5089 ms 1681→420 tok
  chat claude-opus-5-5             |███████                                 |   901 ms 425→100 tok US$0.0037
  execute_tool buscar_pedido       |       █                                |    81 ms
  execute_tool buscar_pedido       |       █                                |    81 ms
  execute_tool buscar_pedido       |       ✗                                |    81 ms  ✗ pedido 9999 não existe
  chat claude-opus-5-5             |        █████████                       |  1201 ms 576→140 tok US$0.0051
  execute_tool cotar_frete         |                 ██                     |   251 ms
  execute_tool cotar_frete         |                 ███████████            |  1402 ms
  chat claude-opus-5-5             |                            ████████████|  1501 ms 680→180 tok US$0.0063
```

Essa saída é real: `npm run demo` roda o agente com um modelo falso (com latência), sem API.

---

## 9.1 Trace, span e contexto

| Conceito | O que é | No código |
|---|---|---|
| **Trace** | Uma execução inteira (um pedido do usuário). ID de 16 bytes | `traceId` (o mesmo em todos os spans do pedido) |
| **Span** | Um pedaço com início e fim | Chamada ao modelo, ferramenta, o agente inteiro |
| **Pai/filho** | Spans formam uma árvore | `parentId` |
| **Atributos** | Chave/valor sobre o span | `gen_ai.usage.input_tokens`, `gen_ai.tool.name` |
| **Status** | ok ou erro (com mensagem) | O `✗` da cascata |

### Como o span sabe quem é o pai?

Passar `parentSpan` como parâmetro por todo o código seria inviável. O código usa `AsyncLocalStorage`, do Node: um "contexto" que acompanha a execução através de `await`, `Promise.all` e `setTimeout`. `withSpan` roda a função **dentro** do contexto do novo span; qualquer `withSpan` chamado lá dentro, por mais fundo que seja, acha o pai sozinho.

Repare nas 3 ferramentas `buscar_pedido` da cascata: rodaram em `Promise.all`, e as três ficaram filhas do mesmo pai, cada uma com o seu span. É exatamente o mecanismo que o OpenTelemetry usa no Node (o `AsyncLocalStorageContextManager`).

### O que a cascata mostra que a soma não mostra

```
tempo no modelo: 3604 ms | em ferramentas (somado): 1896 ms | total: 5089 ms
ferramenta mais lenta: execute_tool cotar_frete (1402 ms): é ela que segura o passo inteiro
```

As duas cotações rodam em paralelo, mas o passo só anda quando **a mais lenta** termina. Somar o tempo das ferramentas (1.896 ms) engana; a cascata mostra que o CEP do Nordeste (1.402 ms) é o gargalo. E o erro do pedido 9999 não derrubou nada, mas está marcado. Sem o trace, ele sumiria dentro de uma resposta que "parece certa".

---

## 9.2 As convenções GenAI do OpenTelemetry

Os nomes e atributos seguem as [convenções semânticas GenAI](https://opentelemetry.io/docs/specs/semconv/gen-ai/) do OpenTelemetry:

| Span | Nome | Atributos principais |
|---|---|---|
| O agente | `invoke_agent {nome}` | `gen_ai.operation.name=invoke_agent`, `gen_ai.agent.name` |
| Chamada ao modelo | `chat {modelo}` | `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.id`, `gen_ai.response.finish_reasons`, `gen_ai.usage.input_tokens` / `output_tokens` |
| Ferramenta | `execute_tool {nome}` | `gen_ai.tool.name`, `gen_ai.tool.call.id` |

Atributos `app.*` são nossos: custo, release (`app.release`, para comparar versões como no tópico 16), usuário. Usar os nomes padrão é o que faz um backend que entende GenAI (Langfuse, Datadog, Grafana…) mostrar tokens, modelo e ferramentas **sem configuração**.

---

## 9.3 Logs estruturados, ligados ao trace

`log()` grava JSON por linha, e pega `trace_id` e `span_id` do mesmo contexto. `npm run logs` filtra os logs do último trace:

```
16:21:11.701 info  [invoke_agent suporte] pedido recebido {"chars":69}
16:21:12.685 warn  [execute_tool buscar_pedido] ferramenta falhou {"tool":"buscar_pedido","error":"pedido 9999 não existe"}
16:21:16.790 info  [invoke_agent suporte] resposta enviada {"steps":3,"tokens":2101}
```

| Log de texto | Log estruturado |
|---|---|
| `ERRO: pedido 9999 não existe` | `{"level":"warn","msg":"ferramenta falhou","tool":"buscar_pedido","trace_id":"2c1d…"}` |
| Achar com `grep` e torcer | Filtrar por campo: todos os `warn` de `buscar_pedido` hoje |
| Qual pedido do usuário? Não dá para saber | `trace_id` leva ao trace inteiro |

O cuidado: **não logue o prompt e a resposta inteiros por padrão**. Têm dados pessoais (lição 10). O código loga o tamanho (`chars: 69`), não o texto.

---

## 9.4 OTLP: o formato que todo backend aceita

`npm run otlp -- --mostrar` imprime um span no formato **OTLP/HTTP JSON**, montado à mão. O que surpreende quem monta pela primeira vez:

- **Tempos em nanossegundos, como string**: `"startTimeUnixNano": "1796746871702260000"`. Um `number` do JavaScript não tem precisão para isso (passa de 2^53); por isso o código usa `BigInt`.
- **Atributos como lista tipada**: `{"key": "gen_ai.usage.input_tokens", "value": {"intValue": "425"}}`. Inteiro também vai como string, pelo mesmo motivo.
- **O `kind` muda de número**: no formato OTLP, `CLIENT = 3`; na API JavaScript do OpenTelemetry, `SpanKind.CLIENT = 2` (o `npm run sdk` mostra `kind 2`). O protocolo reserva o 0 para "não especificado"; a API JS não.

`npm run otlp` envia para `OTLP_URL` (padrão `http://localhost:4318/v1/traces`). Para ver numa interface, suba um Jaeger local:

```sh
docker run -p 16686:16686 -p 4318:4318 jaegertracing/all-in-one
npm run otlp         # depois abra http://localhost:16686
```

Langfuse e outros aceitam OTLP no próprio endpoint (`OTLP_URL` + `OTLP_AUTH` com as chaves do projeto). Esse é o ponto do OpenTelemetry: **instrumente uma vez, troque o backend sem mexer no código**.

---

## 9.5 O OpenTelemetry que já vem no SDK

O SDK da Anthropic cria spans sozinho quando há um `TracerProvider`. `npm run sdk` registra um provider em memória, faz uma chamada contra um servidor falso e imprime o que o SDK gerou:

```
  anthropic.messages.create  (kind 2, pai: nenhum)
    gen_ai.provider.name = "anthropic"
    gen_ai.operation.name = "chat"
    gen_ai.request.model = "claude-opus-5-5"
    gen_ai.request.max_tokens = 10
    gen_ai.usage.input_tokens = 12
    gen_ai.usage.output_tokens = 3
    anthropic.request.id = "req_falso_123"
    anthropic.message.stop_reason = "end_turn"
    http.response.status_code = 200
    url.full = "http://127.0.0.1:59055/v1/messages"
    ...
```

| | Tracer à mão | SDK com OpenTelemetry |
|---|---|---|
| Spans de chamada ao modelo | Você cria | Automático (`anthropic.messages.create`) |
| Spans de agente e de ferramenta | Você cria | Você cria (com a API do OpenTelemetry), e os do SDK aninham dentro |
| `request-id` da Anthropic | Você copia do cabeçalho | Automático (`anthropic.request.id`): é o que o suporte pede |
| Prompt e resposta no span | Você decide | Desligado por padrão (`traces.contentMode: "metadata_only"`) |
| Tokens de entrada | `usage.input_tokens` da API (**sem** cache) | `gen_ai.usage.input_tokens` (**com** leituras e escritas de cache) |

A última linha é uma armadilha: os dois números têm o mesmo nome de conceito e significados diferentes. Somar o cache por cima do valor do SDK conta duas vezes.

Na prática: use o OpenTelemetry do SDK para as chamadas ao modelo, e crie você os spans de agente e ferramenta com `@opentelemetry/api`. O tracer à mão desta lição serve para entender o que está dentro.

---

## 9.6 As ferramentas do roadmap

| Ferramenta | Como coleta | Ponto forte |
|---|---|---|
| **LangSmith** | SDK próprio / integração com LangChain, e OpenTelemetry | Traces + datasets + evals no mesmo lugar (lição 8) |
| **Langfuse** | SDK próprio e OTLP; open source, dá para hospedar | Traces, custo, prompts versionados, avaliações |
| **Helicone** | **Proxy**: você troca o `baseURL` e ele registra cada pedido | Zero código; mas só vê as chamadas ao modelo, não as ferramentas |
| **OpenLLMetry** | Instrumentação OpenTelemetry pronta para SDKs de LLM | Padrão aberto, manda para qualquer backend OTLP |

O jeito proxy (Helicone) e o jeito trace (os outros) veem coisas diferentes. O proxy vê **cada pedido HTTP**, mas não sabe que três pedidos foram o mesmo agente, nem quanto tempo a ferramenta levou entre eles. A cascata desta lição só existe com spans criados **dentro** do seu código.

---

## Rodando o código

```sh
cd 09-observability
npm install
npm run demo                  # sem API
npm run logs                  # sem API
npm run otlp -- --mostrar     # sem API
npm run sdk                   # sem API
ant auth login                # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run agente -- "Quando chega o pedido 1043?"
npm run ver
```

## Experimente

1. No `agent`, troque o `Promise.all` das ferramentas por um `for` com `await`. Rode `npm run demo` e compare a cascata. Quanto o total aumentou?
2. Tire o `ctx.run(span, ...)` de `withSpan` (chame `fn(span)` direto). O que acontece com o `parentId` dos spans? E com o `trace_id` dos logs?
3. Adicione um atributo `app.prompt_hash` (um hash do system prompt) ao span `chat`. Para que ele serve quando você muda o prompt? (Dica: tópico 16 do AI Engineer.)
4. Rode o Jaeger, `npm run demo` e `npm run otlp`. Ache o span com erro na interface. A cascata do Jaeger mostra a mesma coisa que a do terminal?
5. No `sdkSpans`, troque para `openTelemetry: { tracerProvider: provider, traces: { contentMode: "content" } }` e rode de novo. Que atributos novos aparecem? O que isso significa para dados pessoais?
6. Crie um span pai com `trace.getTracer("x").startActiveSpan(...)` do `@opentelemetry/api` em volta da chamada do `sdkSpans`. O span do SDK vira filho dele?

## Resumo

- **Trace** = árvore de um pedido; **span** = cada chamada ao modelo ou ferramenta, com tempo, atributos e status.
- **O contexto** (AsyncLocalStorage no Node) faz cada span achar o pai sozinho, inclusive em `Promise.all`.
- **A cascata** mostra o gargalo real (a ferramenta mais lenta de um passo paralelo) e erros que a resposta esconde.
- **Logs estruturados** com `trace_id` ligam cada linha ao pedido. Não logue prompt e resposta inteiros por padrão.
- **Convenções `gen_ai.*` e OTLP** = instrumente uma vez, use qualquer backend.
- **O SDK já emite spans** das chamadas ao modelo; os de agente e ferramenta são seus. Cuidado: `gen_ai.usage.input_tokens` do SDK inclui cache.
- **Proxy** (Helicone) vê pedidos; **trace** vê o agente. São coisas diferentes.
