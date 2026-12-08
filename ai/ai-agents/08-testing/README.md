# 08-testing

Exemplo da lição 8 ([Testando agentes: unidade, integração, métricas e revisão humana](../08-testing.md)). Tudo está em `testing.ts`: um agente de suporte escrito para ser testável, 24 testes sem API (ferramentas e harness com modelo falso), métricas com o modelo real (pass^k, pass@k, latência) e juiz calibrado por revisão humana (kappa).

```sh
npm install
npm test                           # sem API: 24 testes
ant auth login                     # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run metricas                   # 5 casos × 3 repetições com o modelo real
npm run juiz                       # o Haiku avalia o tom
npm run revisar                    # você avalia (s/n)
npm run concordancia               # sem API: juiz × humano, kappa de Cohen
```
