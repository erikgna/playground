# 07-harness

Exemplo da lição 7 ([Harness engineering e frameworks: o que eles fazem por você](../07-harness.md)): um mini-framework de grafo (nó, aresta, checkpoint atômico, interrupt para aprovação), o mesmo agente no Tool Runner do SDK, e o Tool Runner espiado contra uma API falsa.

```sh
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run desenhar                   # sem API: o grafo em Mermaid
npm run simular                    # sem API: crash, retomada e o e-mail duplicado
npm run espiar                     # sem API: o que o Tool Runner manda de verdade
npm run grafo                      # para antes de escrever, à espera de aprovação
npm run retomar -- sim
CAIR_EM=3 npm run grafo && npm run retomar
APROVAR=nao npm run runner
```
