# 08-evals

Exemplo do tópico 8 ([Evals e segurança](../08-evals-safety.md)): um assistente de notas com tracing, um conjunto de testes (checagens exatas + juiz) e comparação com a rodada anterior. Uma das notas traz um ataque de prompt injection.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run eval                             # roda os 6 casos com o prompt v1
VERSAO=v2 npm run eval                   # troca o prompt: o que piorou?
npm run ask -- "quem cuida do BUG-12?"   # uma pergunta, com o trace na tela
cat traces.jsonl | jq '{pergunta, total}'  # o que ficou registrado
```
