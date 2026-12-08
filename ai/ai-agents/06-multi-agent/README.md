# 06-multi-agent

Exemplo da lição 6 ([Multi-agentes: supervisor, subagentes e handoff](../06-multi-agent.md)): análise de 3 fornecedores com um agente só e com supervisor + subagentes de contexto isolado (com o fato-chave que se perde quando o resumo é curto), e um atendimento com handoff entre especialistas.

```sh
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run corpus                     # sem API: tamanho dos documentos e onde estão os fatos-chave
npm run comparar                   # único × supervisor × supervisor com resumo de 25 palavras
PALAVRAS=25 npm run supervisor
npm run handoff                    # triagem → financeiro → técnico
```
