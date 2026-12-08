# 01-react

Exemplo da lição 1 ([ReAct à mão: o agente antes do tool use nativo](../01-react.md)): reAct em texto com parser feito à mão, o mesmo agente com tool use nativo, e um servidor falso para ver como o SDK trata 429, 529 e 400.

```sh
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run parser                     # sem API: o parser contra 8 saídas estranhas e a calculadora sem eval
npm run retry                      # sem API: servidor falso responde 429/529/400; quando o SDK tenta de novo?
npm run texto -- "Quantas vezes a área de Manaus é maior que a de Brasília?"
npm run nativo -- "Quantas vezes a área de Manaus é maior que a de Brasília?"
npm run comparar                   # texto × nativo: acertos, passos, erros de formato, tokens
```
