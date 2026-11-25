# 11-ship

Exemplo do tópico 11 ([Entregar a feature](../11-shipping.md)): o agente de notas atrás de um servidor HTTP com página web. Streaming via SSE, aprovação humana para `apagar_nota`, cancelamento e execução durável (cada passo salvo em `runs/`).

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm start                                          # http://localhost:3000
rm -rf runs notas.json                             # volta ao início
```

Para ver a durabilidade: peça "apague a nota fornecedor.md", não aprove, derrube o servidor, suba de novo e recarregue a página.
