# 02-prompt-json

Exemplo do tópico 2 ([Instruções e dados organizados](../02-prompting-structured-output.md)): transforma a mensagem de um cliente em JSON organizado.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run extract -- "Oi, sou a Bia (bia@loja.com). Fui cobrada duas vezes no plano Pro!"
npm run extract -- "quero cancelar"     # nome e email devem vir null
```
