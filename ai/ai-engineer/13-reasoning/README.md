# 13-reasoning

Exemplo do tópico 13 ([Modelos de raciocínio](../13-reasoning.md)): o resumo do pensamento, o custo do thinking, effort low/medium/high nos mesmos problemas, thinking ligado e desligado, e thinking intercalado com ferramentas.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run ver -- "problema"   # resumo do pensamento + tokens de thinking + tempo até o 1º texto
npm run esforco             # Opus 5.5 com effort low, medium, high: acerto × custo × tempo
npm run desligado           # Haiku 5.5 com thinking desligado vs ligado
npm run ferramentas         # pensa → ferramenta → pensa → responde
```
