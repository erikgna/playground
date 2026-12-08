# 04-memory

Exemplo da lição 4 ([Memória de agente: lembrar, consolidar e esquecer](../04-memory.md)): um assistente pessoal em 5 sessões ao longo de 60 dias simulados: episódios recuperados por recência + importância + relevância, fatos consolidados (adicionar/atualizar/remover) e envelhecimento.

```sh
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run pontuar                    # sem API: a fórmula de recuperação em 3 datas
npm run simular                    # 5 sessões → memoria.json
npm run mostrar                    # sem API: fatos e episódios
npm run perguntar -- "Que restaurante você me recomenda?"
npm run esquecer -- 180            # sem API: o que some até o dia 180
```
