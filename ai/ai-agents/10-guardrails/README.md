# 10-guardrails

Exemplo da lição 10 ([Segurança de agentes: permissões, sandbox, viés e red team](../10-guardrails.md)): permissões permitir/perguntar/negar com normalização, 8 trechos hostis contra vm × processo × processo sem rede, 4 ataques e um caso legítimo em 2 políticas, teste contrafactual de viés e moderação de saída.

```sh
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run regras                     # sem API: decisões e tentativas de burlar
npm run sandbox                    # sem API: o que vaza em cada nível
npm run redteam                    # ataques × políticas, contados pelo log
npm run vies                       # muda só nome/cidade: o limite muda?
npm run toxico                     # guardrail de saída
```
