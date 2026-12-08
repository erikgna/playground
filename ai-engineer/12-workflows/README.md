# 12-workflows

Exemplo do tópico 12 ([Padrões de workflow](../12-workflows.md)): um atendimento de suporte montado com chaining, routing, parallelization, orchestrator-workers e evaluator-optimizer, e comparado com a versão agente nos mesmos tickets.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run fluxo -- "recebi o pedido 1042 e me arrependi"   # extrai → gate → rota → responde
npm run paralelo                                          # 3 checagens em paralelo + votação
npm run orquestrador                                      # o modelo divide o relatório da semana
npm run refinar -- --fraco "o pedido 1043 não chegou!"    # gera → avalia → corrige
npm run comparar                                          # workflow vs agente: acerto, custo, tempo
```
