# chat-cli

Exemplos práticos dos tópicos 1, 2 e 3 do [roadmap](../../ai-engineer-roadmap.md). Cada arquivo é comentado linha a linha; leia o código junto com o `.md` do tópico.

| Arquivo | Tópico | Precisa de API? | O que mostra |
|---|---|---|---|
| `sampler.ts` | [1.3](../01-how-llms-behave.md#13-sampling-por-que-as-saídas-variam) | não | softmax, temperature, top-p, top-k e por que T baixo não garante saída igual |
| `tokens.ts` | [1.1](../01-how-llms-behave.md#11-tokens) | sim (grátis) | contagem de tokens: PT vs EN, JSON formatado vs minificado, formatos de número |
| `chat.ts` | [1.4](../01-how-llms-behave.md#14-build-cli-de-chat-com-streaming) | sim | chat com streaming; tokens, % da janela, TTFT e custo por turno; ferramentas (tópico 3) |
| `extract.ts` | [2.5](../02-prompting-structured-output.md#25-build-comando-extrair-no-cli-de-chat) | sim | system prompt + few-shot + effort + structured output (Zod) |
| `tools.ts` | [3.4](../03-tool-function-calling.md#34-build-ferramentas-no-cli-de-chat) | sim | ferramentas `list_files`, `read_file` e `web_search`; ciclo tool_use → tool_result (também usado pelo `chat.ts`) |

## Setup

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
```

## Rodar

```sh
npm run sampler                     # sem API: rode primeiro
npm run tokens                      # countTokens não gera resposta, então não é cobrado
npm run chat                        # dentro do chat: /extrair <texto>, /limpar, /sair
npm run extract -- "Oi, sou o Rui (rui@padaria.com.br), plano Pro. O relatório não abre desde ontem."
npm run tools -- "o que o extract.ts faz?"   # mostra cada chamada de ferramenta
TOOLS_ROOT=.. npm run chat                  # ferramentas enxergam a pasta ai-engineer
npm run typecheck
```

## Próximos experimentos

Estão listados no fim de cada tópico ("Experimentos com o CLI" e "Experimentos com o extrator"). Para começar:

- `sampler.ts`: troque os `LOGITS` e veja como a distribuição muda.
- `chat.ts`: converse 10 turnos e observe o `in` crescer, mesmo com perguntas curtas.
- `extract.ts`: rode `"quero cancelar"` (os campos devem vir `null`), depois remova o `.nullable()` do `email` e veja o modelo inventar um.
- `tools.ts`: peça "leia ../../ai-engineer-roadmap.md" e veja o erro de pasta proibida e o que o modelo faz depois.
