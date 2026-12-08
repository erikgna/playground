# 01-llm-basics

Exemplo do tópico 1 ([Como um LLM funciona](../01-how-llms-behave.md)): tokens, sorteio da próxima palavra e resposta ao vivo.

```sh
npm install
npm run sampling                                  # simula o sorteio (não precisa de API)
export ANTHROPIC_API_KEY=sk-ant-...
npm run tokens -- "Olá, mundo! Hello, world!"     # conta tokens (grátis)
npm run chat -- "explique recursão em 3 frases"   # resposta ao vivo, com tempo e custo
```
