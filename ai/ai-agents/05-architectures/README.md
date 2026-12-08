# 05-architectures

Exemplo da lição 5 ([Arquiteturas de agente: RAG agente, planner-executor, DAG e autocrítica](../05-architectures.md)): o mesmo mundo (vendas e documentos de uma rede de lojas) com várias arquiteturas, e uma função escrita com autocrítica, feedback de testes e Reflexion.

```sh
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run ondas                      # sem API: o escalonador do DAG (ondas, ciclo, dependência que falta)
npm run rag                        # RAG fixo × RAG agente numa pergunta multi-hop
npm run comparar                   # react × plano × dag: chamadas, tokens, tempo
npm run refletir                   # autocrítica × testes × Reflexion
```
