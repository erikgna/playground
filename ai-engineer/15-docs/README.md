# 15-docs

Exemplo do tópico 15 ([Documentos e multimodal](../15-documents.md)): 5 faturas em PDF geradas com gabarito (simples, desenhada fora de ordem, total no topo, escaneada, datas por extenso). O código compara PDF direto com texto extraído, mede a resolução de imagem contra tokens, responde com citação de página e extrai em lote.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run gerar                  # notas/*.pdf + notas/gabarito.json (sem API)
npm run extrair                # PDF direto vs texto extraído: acerto por campo, tokens, custo
npm run imagem                 # a mesma fatura em 300, 600, 1200, 2400 px: tokens × acerto
npm run citar -- "pergunta"    # resposta com citação [Fatura NF-x, p. 1: "..."]
npm run lote                   # as 5 faturas pelo Batch API (50% mais barato)
MODELO=claude-haiku-5-5 npm run extrair   # o mesmo com um modelo barato
```
