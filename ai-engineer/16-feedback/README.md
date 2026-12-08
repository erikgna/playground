# 16-feedback

Exemplo do tópico 16 ([O ciclo de feedback em produção](../16-feedback-loop.md)): releases versionadas (prompt + modelo + effort), tráfego simulado com 👍/👎, painel por release, juiz numa amostra do tráfego, curadoria de casos ruins para o eval set, shadow com juiz pareado e ativação com gate e rollback.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...

npm run trafego                 # usuários usam a release ativa (suporte@1)
npm run painel                  # 👍, juiz, custo e latência por release (sem API)
npm run online                  # juiz numa amostra (AMOSTRA=0.5 por padrão)
npm run curar                   # 👎 e reprovados pelo juiz → candidatos.jsonl
#   edite candidatos.jsonl: escreva os checks e "aprovado": true
npm run curar -- --promover     # aprovados → eval-set.json
npm run eval -- suporte@1       # eval da ativa com o eval set novo
npm run eval -- suporte@3       # eval da candidata
npm run shadow -- suporte@3     # a candidata responde o tráfego real, juiz compara
npm run ativar -- suporte@3     # só ativa se não piorar nenhum caso
npm run ativar -- suporte@1 --forcar   # rollback
```

`releases.json` e `eval-set.json` são versionados. Traces, notas, avaliações do juiz, candidatos e resultados ficam fora do git.
