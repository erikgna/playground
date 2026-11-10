# 02-prompt-json

Exemplo simples do tópico 2 ([Prompting & Structured Output](../02-prompting-structured-output.md)), em um arquivo (`extract.ts`): system prompt, um exemplo few-shot, `effort` e structured output com Zod. A versão completa está no [`chat-cli`](../chat-cli/).

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run extract -- "Oi, sou a Bia (bia@loja.com). Fui cobrada duas vezes no plano Pro!"
npm run extract -- "quero cancelar"     # nome e email devem vir null
```
