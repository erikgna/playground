# 09-observability

Exemplo da lição 9 ([Debugging e monitoramento: traces, spans e logs estruturados](../09-observability.md)): um tracer feito à mão (AsyncLocalStorage, spans gen_ai.*), cascata no terminal, logs ligados ao trace, export OTLP/HTTP JSON, e os spans que o próprio SDK gera.

```sh
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run demo                       # sem API: agente com modelo falso → traces.jsonl e a cascata
npm run logs                       # sem API: logs do último trace
npm run otlp -- --mostrar          # sem API: um span em OTLP JSON
npm run sdk                        # sem API: spans do SDK contra uma API falsa
npm run agente -- "Quando chega o pedido 1043?"
npm run otlp                       # envia para OTLP_URL (ex.: Jaeger local)
```
