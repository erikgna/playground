# 5. Context Engineering: escolher o que o modelo lê

Pré-requisitos: tópicos [1](01-how-llms-behave.md) a [4](04-embeddings-rag.md). Código do tópico: [`05-context/context.ts`](05-context/context.ts)

## A ideia em uma frase

O modelo só sabe o que você manda **agora**. Instruções, conversa, resultados de ferramentas, trechos de documentos: tudo isso é o **contexto**. Context engineering é **escolher com cuidado o que entra nele**, em vez de ir empilhando tudo.

> Analogia: é como arrumar a mochila para uma viagem. Não cabe tudo, e levar coisa demais atrapalha. Leve o que vai usar.

O que vai em cada chamada:

```
┌─────────── o que o modelo lê em UMA chamada ───────────┐
│ ferramentas      (quase nunca muda)                    │
│ instruções       (quase nunca muda)                    │
│ memória          (o que sabemos sobre o usuário)       │
│ resumo           (o que já aconteceu antes)            │
│ conversa recente                                       │
│ pergunta atual   (muda sempre)                         │
└────────────────────────────────────────────────────────┘
   seu código monta isso de novo em TODA chamada
```

---

## 5.1 Menos é mais

Mais contexto não significa resposta melhor. Cada pedaço de texto disputa a atenção do modelo com todos os outros. Uma instrução importante no meio de 200 páginas de log tem menos força.

Contexto demais custa três vezes:

- **Dinheiro:** cada token é cobrado em toda chamada.
- **Tempo:** mais texto, resposta mais lenta.
- **Qualidade:** mais ruído, mais chance de errar.

O objetivo: **o mínimo de texto que deixa a resposta certa fácil de achar.**

### Ordem importa

1. **O que muda pouco vem primeiro** (ferramentas, instruções). Isso deixa a API reaproveitar o começo e cobrar menos (*prompt caching*).
2. **Documentos antes, pergunta no final.**
3. **Separe cada coisa com marcadores**, como `<memoria>`, `<resumo>`, para o modelo saber o que é o quê.

### Agora ou quando precisar?

- **Coloque sempre** o que é pequeno e quase sempre útil (nome do usuário, regras do projeto).
- **Deixe atrás de uma ferramenta** o que é grande ou raramente útil (arquivos, documentação). O modelo busca só quando precisar.

---

## 5.2 Memória: curta e longa

O modelo não lembra de nada. Toda "memória" é seu código mandando informação de novo.

### Memória de curto prazo = a conversa atual

É a lista de mensagens que seu código reenvia a cada turno. Some quando o programa fecha. Problema: **ela só cresce**, e cada turno fica mais caro.

### Memória de longo prazo = guardada fora

Informação salva num arquivo ou banco, que **sobrevive ao fim da conversa** e volta numa conversa futura.

> Analogia: a curto prazo é o que você lembra da reunião de hoje. A longo prazo é o caderno onde você anotou o que importa.

No exemplo deste tópico:
- O modelo tem uma ferramenta `lembrar(chave, valor)`. Quando você diz "moro em Curitiba", ele chama `lembrar("cidade", "Curitiba")`.
- Isso vai para o arquivo `memory.json`.
- Na próxima vez que você abrir o chat, esses fatos entram nas instruções.

Dicas:
- **Guarde fatos que duram** (nome, preferências, decisões). Não guarde a conversa inteira.
- **Use chaves.** Se você salvar `cidade: SP` e depois `cidade: RJ`, o novo substitui o velho. Com uma lista solta, ficariam os dois e o modelo se confundiria.
- **Guarde a data.** Ajuda a saber se o fato ficou velho.
- **Cuidado com o que entra.** Algo errado salvo na memória vai aparecer em **todas** as conversas futuras.

---

## 5.3 Compactação: quando a conversa fica grande demais

Quando o histórico cresce demais, algo precisa sair. Opções, da mais simples à mais esperta:

| Estratégia | O que faz | O que perde |
|---|---|---|
| Manter só as últimas N mensagens | Joga fora o começo | Tudo que é antigo |
| Limpar resultados de ferramentas | Tira arquivos e buscas antigas | Nada grave: dá para buscar de novo |
| **Resumir** | Troca o histórico por um resumo | Detalhes que o resumo não guardou |

O exemplo deste tópico **resume**: quando a conversa passa de um certo tamanho, ele pede ao modelo um resumo e recomeça só com ele.

Um bom pedido de resumo diz **o que guardar**:
- O que o usuário quer e o que estava fazendo por último.
- Decisões tomadas.
- Perguntas em aberto.

E **o que jogar fora**: tentativas que deram errado, conversa fiada.

Dica: meça o tamanho em **tokens**, não em número de mensagens. Uma mensagem com um arquivo pode pesar mais que cem mensagens curtas.

A API da Anthropic também tem versões prontas disso (*context editing* e *compaction*), mas vale fazer a sua primeiro para entender o que acontece.

---

## 5.4 Quando o modelo erra, olhe o contexto

Antes de pensar "o modelo é ruim", pergunte: **o que ele leu?** Quase sempre o problema está lá.

| Problema | Sintoma | O que fazer |
|---|---|---|
| **Demais** | Ignora instruções, respostas genéricas | Cortar: menos documentos, resumir |
| **Conflitante** | Mistura duas versões ("mora em SP" e "mora no RJ") | Memória com chave; a informação nova vale |
| **Velho** | Usa um fato que já mudou | Guardar datas; atualizar a memória |
| **Envenenado** | O mesmo erro se repete sempre | Não salvar qualquer coisa na memória |
| **Faltando** | Inventa a resposta | Verificar se a busca trouxe o que devia |

**Como investigar:** veja exatamente o que foi enviado. No exemplo, o comando `/contexto` mostra isso. Leia como se você fosse o modelo: a resposta estava lá? Estava clara?

---

## Rodando o código

```sh
cd 05-context
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm start
```

Exemplo de sessão:

```
> meu nome é Ana, moro em Curitiba e programo em Go
  → lembrar(nome = "Ana")
  → lembrar(cidade = "Curitiba")
  → lembrar(linguagem_favorita = "Go")
Prazer, Ana! Anotado.

> /sair

$ npm start
memória de longo prazo: 3 fatos em memory.json

> que linguagem você me recomenda?
Go, que você já usa...
```

Comandos:
- `/contexto`: mostra o que vai para o modelo na próxima chamada.
- `/compactar`: força o resumo agora.
- `/sair`: fecha. A memória continua no `memory.json`.

## Experimente

1. Converse, saia, entre de novo e pergunte "o que você sabe sobre mim?".
2. Diga "moro em SP", depois "me mudei para o RJ". Abra o `memory.json`. Ficou só um?
3. Converse até compactar e pergunte algo de um detalhe antigo. Ele lembra?

## Resumo

- **Contexto** = tudo que o modelo lê numa chamada. Seu código monta toda vez.
- **Menos é mais**: só o que ajuda a responder.
- **Curto prazo** = a conversa. **Longo prazo** = guardado fora, trazido de volta.
- **Compactar** = resumir quando a conversa fica grande.
- Quando errar, **olhe o contexto primeiro**.
