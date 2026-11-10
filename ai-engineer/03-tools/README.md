# 03-tools

Exemplo do tópico 3 ([Ferramentas](../03-tool-function-calling.md)): o modelo pede para buscar um pedido, o código busca e devolve.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run ask -- "qual o status do pedido 1001?"
npm run ask -- "compare os pedidos 1001 e 1002"   # duas buscas ao mesmo tempo
npm run ask -- "onde está o pedido 9999?"         # pedido que não existe
npm run ask -- "quanto é 17 x 23?"                # não precisa de ferramenta
```
