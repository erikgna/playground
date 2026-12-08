# 05-context

Exemplo do tópico 5 ([Context Engineering](../05-context-engineering.md)): um chat que lembra de você entre sessões e resume a conversa quando ela fica grande.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm start
> meu nome é Ana, moro em Curitiba e programo em Go   # o modelo salva na memória
> /contexto                                          # mostra o que o modelo vai ler
> /compactar                                         # resume a conversa
> /sair
npm start                                            # nova sessão: ainda lembra de você
```
