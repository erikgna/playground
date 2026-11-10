# 01-llm-basics

Exemplo simples do tópico 1 ([How LLMs Behave](../01-how-llms-behave.md)), em um arquivo (`llm.ts`). A versão completa está no [`chat-cli`](../chat-cli/).

```sh
npm install
npm run sampling                                  # sem API: softmax + temperature + sorteio
export ANTHROPIC_API_KEY=sk-ant-...
npm run tokens -- "Olá, mundo! Hello, world!"     # countTokens é grátis
npm run chat -- "explique recursão em 3 frases"   # streaming, TTFT, tokens e custo
```
