# 05-context

Exemplo do tópico 5 ([Context Engineering](../05-context-engineering.md)), em um arquivo (`context.ts`): um chat no terminal com memória de curto prazo (o histórico), memória de longo prazo (`memory.json`, salva pela ferramenta `lembrar`) e compactação do histórico em resumo.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm start
> meu nome é Ana, moro em Curitiba e programo em Go   # o modelo chama `lembrar`
> /contexto                                          # o que vai na próxima chamada
> /compactar                                         # histórico → resumo
> /sair
npm start                                            # nova sessão: ainda sabe quem você é
```
