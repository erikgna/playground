# 09-prod

Exemplo do tópico 9 ([Produção](../09-production.md)): um assistente de suporte com um manual longo, usado para mostrar prompt caching, escolha de modelo pela tarefa, orçamento por usuário, retry com modelo reserva e a Batch API.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run cache                                      # 3 perguntas sem cache e com cache
npm run cache -- --quebrado                        # timestamp no início do prompt: cache nunca acerta
npm run route -- "qual o valor do frete expresso?" # Haiku classifica, escolhe o modelo, confere o orçamento
npm run falha                                      # timeout simulado → retry → modelo reserva
npm run batch                                      # Batch API, 50% mais barato
rm gastos.json                                     # zera o orçamento dos usuários
```
