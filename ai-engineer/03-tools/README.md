# 03-tools

Exemplo simples do tópico 3 ([Tool / Function Calling](../03-tool-function-calling.md)), em um arquivo (`tools.ts`): uma ferramenta `buscar_pedido` sobre dados falsos e o ciclo `tool_use` → `tool_result` escrito à mão. A versão completa está no [`chat-cli`](../chat-cli/).

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run ask -- "qual o status do pedido 1001?"
npm run ask -- "compare os pedidos 1001 e 1002"   # chamadas em paralelo
npm run ask -- "onde está o pedido 9999?"         # erro devolvido ao modelo
npm run ask -- "quanto é 17 x 23?"                # não usa a ferramenta
```
