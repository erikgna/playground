# 03-tool-design

Exemplo da lição 3 ([Design de ferramentas: a interface que o modelo enxerga](../03-tool-design.md)): as mesmas 6 ferramentas (busca, código, banco, API, mensagens, arquivos) num conjunto "ruim" e num "bom": escolha da ferramenta, recuperação de erros e o sandbox de código testado.

```sh
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run ferramentas                # sem API: cada ferramenta com entradas boas e hostis
npm run selecao                    # 10 pedidos × 2 conjuntos: a ferramenta certa foi escolhida?
npm run erros                      # erro opaco × erro que ensina
npm run agente -- "Quanto faturamos com pedidos pagos, em dólares?"
```
