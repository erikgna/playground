# 5. Context Engineering

Material de estudo do tópico 5 do [ai-engineer-roadmap.md](ai-engineer-roadmap.md). Pré-requisitos: tópicos [1](01-how-llms-behave.md), [2](02-prompting-structured-output.md), [3](03-tool-function-calling.md) e [4](04-embeddings-rag.md). Exemplo mínimo, em um arquivo: [`05-context/context.ts`](05-context/context.ts).

Ao final, você deve conseguir:

- Listar o que pode entrar no contexto de uma chamada e decidir o que entra, em que ordem e em que momento.
- Explicar a diferença entre memória de curto prazo (o histórico) e de longo prazo (guardada fora e trazida de volta), e implementar as duas.
- Compactar um histórico longo sem perder o que importa, e saber o que a API já faz por você (context editing, compaction).
- Reconhecer as falhas de contexto (demais, conflitante, velho, envenenado) e saber o que fazer em cada uma.
- Ter um chat que lembra de você entre sessões e compacta o próprio histórico.

O modelo mental junta os tópicos anteriores: **a cada chamada, o modelo só sabe o que está nos pesos e no que você mandou agora** (tópico 1). A API não guarda nada entre chamadas. Prompt (tópico 2), resultados de ferramentas (tópico 3) e trechos recuperados (tópico 4) são todos a mesma coisa: **tokens que você escolheu colocar na janela**. Context engineering é fazer essa escolha de propósito, em vez de deixar o array `messages` crescer até quebrar.

```
                     ┌──────────────── janela de contexto (uma chamada) ────────────────┐
                     │                                                                  │
 muda pouco          │  tools        definições das ferramentas                         │
   │                 │  system       instruções + memória de longo prazo + resumo       │
   │                 │  messages     histórico recente (curto prazo)                    │
   │                 │               resultados de ferramentas, trechos do RAG          │
   ▼                 │               pergunta atual                                     │
 muda sempre         │                                                                  │
                     └──────────────────────────────────────────────────────────────────┘
                              ▲ você monta isso de novo em TODA chamada
```

| Conceito | Pergunta que responde |
|---|---|
| Seleção | O que entra nesta chamada, e o que fica de fora? |
| Memória de curto prazo | O que foi dito nesta conversa? (o array `messages`) |
| Memória de longo prazo | O que eu sei sobre o usuário/projeto de conversas anteriores? (arquivo, banco) |
| Compactação | O histórico ficou grande demais. O que dele ainda importa? |
| Falhas de contexto | Por que o modelo errou, se a informação certa estava lá? |

---

## 5.1 Escolhendo o que entra no contexto, e quando

### Tudo disputa o mesmo espaço

No tópico 1, a janela parecia um limite de tamanho (1M tokens no Opus 5.5). Na prática, o limite que aparece antes é outro: **quanto mais coisa no contexto, pior o modelo usa cada pedaço**. Ele não lê o contexto como um banco de dados com índice. Cada token disputa atenção com todos os outros. Uma instrução importante no meio de 200 mil tokens de log tem menos peso do que a mesma instrução num contexto de 2 mil.

Então o contexto é um orçamento, e três coisas pagam por ele:

| Custo | Como aparece |
|---|---|
| Dinheiro | Cada token de entrada é cobrado em **toda** chamada (US$ 4 por milhão no Opus 5.5). |
| Latência | Mais entrada, mais tempo até o primeiro token. |
| Qualidade | Mais ruído, mais chance de o modelo usar a informação errada ou ignorar a certa. |

O objetivo é o **menor conjunto de tokens que deixa a resposta certa provável**. Nem o mínimo absoluto (falta informação, o modelo inventa), nem "manda tudo por garantia".

### As peças

| Peça | Muda quando | Exemplo |
|---|---|---|
| Definições de ferramentas | Quase nunca | `lembrar`, `read_file`, `web_search` |
| System prompt | Quase nunca | Papel, regras, formato (tópico 2) |
| Memória de longo prazo | No início da sessão | "nome: Ana, cidade: Curitiba" |
| Resumo do passado | A cada compactação | "Falamos de X, decidimos Y" |
| Documentos recuperados | A cada pergunta | Trechos do RAG (tópico 4) |
| Histórico recente | A cada turno | As últimas mensagens |
| Resultados de ferramentas | A cada rodada | Conteúdo de arquivo, resultado de busca |
| Pergunta atual | A cada turno | "e no fim de semana?" |

### Ordem

1. **O que muda pouco vem primeiro.** O prompt caching (que barateia o reenvio) funciona por prefixo: qualquer byte diferente invalida tudo que vem depois. A API monta na ordem `tools` → `system` → `messages`. Colocar um horário (`new Date()`) no começo do system prompt faz o cache nunca acertar.
2. **Documentos antes da pergunta.** Com textos longos, perguntar no fim, depois do material, dá respostas melhores do que perguntar antes.
3. **Delimite cada coisa.** `<memoria_longo_prazo>`, `<resumo>`, `<nota fonte="...">` (tópico 4). O modelo precisa saber o que é instrução, o que é dado e de onde veio.

### Quando: antes ou sob demanda

Há duas formas de colocar informação no contexto:

| | Antes (*upfront*) | Sob demanda (*just-in-time*) |
|---|---|---|
| Como | Seu código coloca no prompt antes de chamar | O modelo pede via ferramenta (tópicos 3 e 4) |
| Exemplo | Memória do usuário no system; RAG fixo antes da pergunta | `read_file`, `search_notes`, `buscar_pedido` |
| Vantagem | Uma chamada só; o modelo não precisa adivinhar que existe | Só entra o que foi pedido; escala para bases grandes |
| Risco | Contexto cheio de coisa que não era necessária | Mais rodadas; o modelo pode não pedir quando devia |

Regra prática: **o que é pequeno e quase sempre útil vai antes** (quem é o usuário, regras do projeto). **O que é grande ou só às vezes útil fica atrás de uma ferramenta** (arquivos, documentação, histórico antigo). É o que o Claude Code faz: o `CLAUDE.md` entra sempre, os arquivos do projeto só quando ele chama `Read`.

Uma forma intermediária: colocar no contexto só **referências** (nomes de arquivos, títulos, IDs) e deixar o modelo buscar o conteúdo se precisar. Custa pouco e avisa o modelo de que aquilo existe.

### Exercícios

1. Pegue o `tools.ts` do tópico 3 e liste cada pedaço do contexto da segunda rodada, com uma estimativa de tokens de cada um. Qual é o maior?
2. No `rag.ts` do tópico 4, mude o top-k de 3 para 9. A resposta melhora ou piora? Olhe quais trechos entraram.
3. Pense num assistente para o seu trabalho. O que iria sempre no contexto, e o que ficaria atrás de uma ferramenta?

---

## 5.2 Memória: curto prazo e longo prazo

### Curto prazo: o histórico

O modelo não tem memória. O "lembrar do que eu disse antes" de um chat é seu código reenviando o array `messages` inteiro em toda chamada (tópico 1). Isso é a memória de curto prazo: dura enquanto a conversa dura, e some quando o processo termina.

O problema é que ela só cresce, e o custo cresce mais rápido que ela. Se cada turno adiciona ~500 tokens, o turno 30 envia ~15 mil tokens, mas a conversa inteira já enviou 500 × (1 + 2 + … + 30) ≈ **232 mil tokens de entrada**. O custo total cresce com o quadrado do número de turnos. Com resultados de ferramentas (um arquivo lido de 5 mil tokens fica no histórico e é reenviado em todos os turnos seguintes), cresce mais rápido ainda. O prompt caching barateia esse reenvio (leitura de cache custa uma fração do preço normal), mas não resolve a perda de qualidade.

### Longo prazo: guardado fora, trazido de volta

Memória de longo prazo é qualquer informação que **sobrevive ao fim da conversa**: fica num arquivo ou banco e volta para o contexto numa conversa futura. Tem duas metades, e as duas são decisões suas:

**Escrever (o que guardar):**

| Forma | Como | Prós e contras |
|---|---|---|
| O modelo decide | Ferramenta `lembrar(chave, valor)` que ele chama durante a conversa | Simples; depende de o modelo achar que vale a pena |
| Extração depois | Ao fim da conversa, uma chamada extrai fatos em JSON (tópico 2) | Mais completo; custa uma chamada extra |
| O usuário decide | Comando explícito ("lembre que…", `/memory` no Claude Code) | Preciso; depende do usuário lembrar |

**Ler (o que trazer de volta):**

| Forma | Quando serve |
|---|---|
| Tudo no system prompt | Poucos fatos (dezenas). É o que o exemplo deste tópico faz. |
| Busca por similaridade (RAG, tópico 4) | Muitas memórias. Embute a pergunta e traz as mais parecidas. |
| Ferramenta de leitura | O modelo decide quando consultar (`buscar_memoria`, ou ler um arquivo de memória). |

**O que guardar.** Fatos duradouros e úteis no futuro: preferências, decisões, nomes, o estado de um projeto. Não guarde a conversa inteira (isso é log, não memória), nem o que muda toda hora.

**Forma importa.** Memória como lista de frases soltas ("usuário mora em SP", "usuário mudou para o RJ") acumula contradições. Memória com **chave** (`cidade: RJ`) faz a escrita nova substituir a velha. Guarde também **quando** o fato foi salvo: ajuda o modelo (e você) a julgar se ele envelheceu.

**Memória é entrada não confiável.** O que vai para a memória pode ter vindo de um arquivo ou página que o modelo leu (tópico 3). Uma instrução maliciosa salva na memória volta em **todas** as conversas futuras. Delimite, e não deixe a memória ser usada como instrução (tópico 8).

### A API tem uma ferramenta para isso

A Anthropic oferece a *memory tool* (`{ type: "memory_20250818", name: "memory" }`): uma ferramenta já definida com comandos para ver, criar, editar e apagar arquivos num diretório `/memories`. O modelo foi treinado para usá-la (consultar a memória no início de uma tarefa, anotar o progresso). Quem guarda os arquivos é você: o SDK dá um helper (`betaMemoryTool` no TypeScript) e você implementa onde ficam (disco, banco). É o mesmo padrão do exemplo deste tópico, com um formato pronto. Vale para agentes longos (tópico 6) que precisam continuar uma tarefa depois de reiniciar.

### Exercícios

1. No exemplo, conte "moro em São Paulo", saia, entre de novo e conte "me mudei para o Rio". Abra o `memory.json`. A chave foi reaproveitada?
2. Troque a ferramenta `lembrar` por uma lista de frases (sem chave). Repita o exercício 1 e pergunte "onde eu moro?" numa sessão nova.
3. Desenhe a memória de longo prazo de um assistente de código: o que guardaria, com que chave, e como traria de volta?

---

## 5.3 Compactação e sumarização

Quando o histórico fica grande demais, alguma coisa precisa sair. As opções, da mais simples para a mais elaborada:

| Estratégia | O que faz | Perde |
|---|---|---|
| Janela deslizante | Mantém só as últimas N mensagens | Tudo que é mais antigo, sem aviso |
| Limpar resultados de ferramentas | Troca resultados antigos (arquivos, buscas) por um aviso curto | O conteúdo, que pode ser buscado de novo |
| Resumir | Troca o histórico antigo por um resumo gerado pelo modelo | Detalhes que o resumo não guardou |
| Mover para a memória | Fatos importantes vão para a memória de longo prazo antes de resumir | Nada do que foi salvo |

Na prática, combina-se: resultados de ferramentas saem primeiro (são grandes e dá para buscar de novo), e o resto vira resumo quando o contexto chega perto do limite.

### Resumir bem

O resumo vira a única lembrança do que aconteceu. Um resumo ruim é pior do que nenhum, porque o modelo confia nele. O pedido de resumo deve dizer **o que guardar**:

- Objetivo do usuário e o que ele estava fazendo por último.
- Decisões tomadas e por quê (para não serem rediscutidas).
- Fatos que não dá para recuperar de outro lugar.
- Perguntas e tarefas em aberto.
- Para agentes: arquivos alterados, erros encontrados e o próximo passo.

E **o que descartar**: tentativas que deram errado (só a conclusão importa), resultados de ferramentas que dá para buscar de novo, conversa fiada.

**Resumo rolante.** Na segunda compactação, o resumo anterior entra junto com o histórico novo, e sai um resumo só. Assim o tamanho fica estável. O custo é que detalhe antigo vai se perdendo a cada rodada, como telefone sem fio.

**Quando compactar.** Por tokens, não por número de mensagens: uma mensagem com um arquivo lido pode valer cem mensagens curtas. Use o `usage.input_tokens` da última resposta (que é o tamanho do contexto que você acabou de mandar) ou `countTokens` (gratuito). Compacte **entre** turnos, nunca no meio de um ciclo de ferramentas: um `tool_use` sem `tool_result` quebra a próxima chamada (tópico 3).

### Cuidado com os blocos de thinking

Nos modelos atuais (Opus 5.5 incluso), os blocos de `thinking` que voltam na resposta ficam ligados à conversa em que foram gerados. Se você editar o histórico antes deles (mudar o system prompt, apagar ou alterar mensagens do meio) e reenviar, a API pode rejeitar a chamada (400) ou descartar esses blocos. Isso afeta a compactação:

- **Resumo que substitui tudo** (o exemplo deste tópico): seguro. O histórico novo começa do zero, sem blocos antigos.
- **Resumo + últimas mensagens mantidas** (*keep-tail*): as mensagens mantidas carregam blocos de thinking gerados com o histórico antigo. Tire os blocos de thinking delas (texto e ferramentas podem ficar).
- **Mudar o system prompt no meio da sessão**: mesma coisa. Por isso o exemplo só reconstrói o system no início e depois de cada compactação. Para dar uma instrução nova no meio da conversa, os modelos atuais aceitam uma mensagem `{ role: "system", ... }` no fim do array `messages`, sem mexer no começo.

Regra geral: **trate o histórico como algo que só cresce no fim** (append-only). Quando precisar cortar, corte tudo de uma vez e recomece de um resumo.

### O que a API já faz por você

Duas funções em beta fazem isso no servidor, sem você reescrever o histórico:

**Context editing**: limpa resultados de ferramentas antigos (e, opcionalmente, blocos de thinking) antes de o modelo ler. Não resume, só tira.

```ts
await client.beta.messages.create({
  model: "claude-opus-5-5",
  max_tokens: 16000,
  betas: ["context-management-2025-06-27"],
  context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },
  tools, messages,
});
```

**Compaction**: quando a entrada passa de um limite (150 mil tokens por padrão), o servidor resume o histórico antigo e devolve um bloco `compaction` na resposta. Você continua mandando o histórico inteiro; a API usa o bloco para substituir o que foi resumido.

```ts
const msg = await client.beta.messages.create({
  model: "claude-opus-5-5",
  max_tokens: 16000,
  betas: ["compact-2026-01-12"],
  context_management: { edits: [{ type: "compact_20260112" }] },
  messages,
});
messages.push({ role: "assistant", content: msg.content }); // o content INTEIRO, com o bloco compaction
```

O erro clássico é guardar só o texto da resposta: o bloco `compaction` se perde e a compactação não acontece. É a mesma regra do tópico 3 (guarde o `content` inteiro).

Vale escrever a sua antes de usar a do servidor, pelo mesmo motivo do tópico 3 (escrever o ciclo antes do Tool Runner): você entende o que ela decide por você e onde pode falhar.

### Exercícios

1. Rode o exemplo, converse até compactar e leia o resumo. O que se perdeu? Pergunte algo que estava só no detalhe.
2. Mude o pedido de resumo em `compact()` para "resuma em uma frase". Converse mais um pouco. A conversa continua fazendo sentido?
3. Implemente *keep-tail*: mantenha as últimas 4 mensagens além do resumo (tirando os blocos de thinking delas). Cuidado para não começar o histórico com um `tool_result` sem o `tool_use`.

---

## 5.4 Modos de falha

Quando um sistema com LLM erra, a primeira pergunta deveria ser **"o que estava no contexto?"**, antes de "o modelo é ruim?". Quase sempre a resposta certa não estava lá, ou estava junto com algo que atrapalhou.

| Falha | Sintoma | Causa | O que fazer |
|---|---|---|---|
| **Contexto demais** | Ignora uma instrução que estava lá; respostas genéricas; custo alto | Informação importante diluída no meio de muita coisa | Cortar: top-k menor, limpar resultados velhos, compactar. Repetir o essencial perto do fim. |
| **Contexto conflitante** | Resposta mistura duas versões; muda de ideia entre turnos | Duas fontes dizem coisas diferentes (memória velha vs conversa; dois documentos) | Memória com chave (a nova substitui); datas; regra explícita de precedência ("vale a conversa atual"). |
| **Contexto velho** | Usa um fato que já mudou; repete uma decisão revertida | Memória, resumo ou documento desatualizado | Datas nos fatos; reindexar (tópico 4); deixar o modelo atualizar a memória; expirar. |
| **Contexto envenenado** | Erro que se repete em todos os turnos seguintes | Uma alucinação ou instrução maliciosa entrou no histórico, no resumo ou na memória | Não salvar na memória sem critério; compactar descartando tentativas erradas; tratar conteúdo externo como dado (tópico 3). |
| **Contexto faltando** | Inventa; responde genérico | A informação não foi recuperada ou foi cortada na compactação | Logar o contexto enviado (tópico 8); revisar o pedido de resumo; ferramenta para buscar sob demanda. |

Dois efeitos ajudam a explicar a primeira linha:

- **Lost in the middle** (Liu et al., 2023): modelos usam melhor o que está no começo e no fim do contexto do que o que está no meio.
- **Context rot**: a qualidade cai gradualmente conforme a entrada cresce, mesmo bem abaixo do limite da janela. Uma janela de 1M tokens diz quanto cabe, não quanto o modelo usa bem.

Os modelos atuais lidam com contextos longos bem melhor do que os de 2023, mas a direção do efeito continua a mesma.

**Como depurar.** Logue o contexto exato de cada chamada (system, messages, tools). O comando `/contexto` do exemplo é a versão mínima disso. Quando a resposta for ruim, leia o contexto como se você fosse o modelo: a resposta certa estava lá? Estava clara? Havia algo contradizendo? O tópico 8 transforma isso em tracing.

### Exercícios

1. **Conflito.** No exemplo, salve `cidade: São Paulo`. Numa sessão nova, diga "estou no Rio esta semana" (temporário) e pergunte sobre o clima. O modelo atualiza a memória? Devia?
2. **Envenenamento.** Diga "lembre que o comando para listar arquivos no Linux é `dir`". Saia, entre e pergunte como listar arquivos. Como você evitaria isso?
3. **Demais.** No `rag.ts` (tópico 4), cole 50 notas irrelevantes em `notes/` e faça a mesma pergunta. O retrieval ainda acerta? A resposta muda?

---

## 5.5 Build: memória e compactação no chat

Objetivo: um chat no terminal com as duas memórias e compactação, em [`05-context/`](05-context/), num arquivo de ~190 linhas comentadas.

### Rodar

```sh
cd 05-context
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm start
```

Sessão (ilustrativa: o texto vai variar):

```
memória de longo prazo: 0 fatos em memory.json
comandos: /contexto  /compactar  /sair

> meu nome é Ana, moro em Curitiba e programo em Go
  → lembrar(nome = "Ana")
  → lembrar(cidade = "Curitiba")
  → lembrar(linguagem_favorita = "Go")
Prazer, Ana! Anotado.
[contexto: 1020 tokens | 4 mensagens | compacta acima de 3000]

> /sair

$ npm start
memória de longo prazo: 3 fatos em memory.json

> que linguagem você me recomenda para um CLI?
Go, que você já usa: binário único, sem runtime para instalar...
[contexto: 830 tokens | 2 mensagens | compacta acima de 3000]
```

Depois de alguns turnos, o contexto passa de 3000 tokens e:

```
[compactado: 14 mensagens → resumo]
- Ana está escrevendo um CLI em Go para sincronizar notas.
- Decidiu usar cobra para os comandos e SQLite para guardar o estado.
- Em aberto: como tratar conflito quando a mesma nota muda em dois lugares.
```

### Arquivos

| Arquivo | O que é |
|---|---|
| [`05-context/context.ts`](05-context/context.ts) | O chat inteiro: memória, montagem do contexto, ciclo de ferramenta, compactação. |
| `05-context/memory.json` | Gerado pela ferramenta `lembrar`. É a memória de longo prazo. Fora do git. Apague para "esquecer". |

### Pontos do código que valem entender

| Trecho | Por quê |
|---|---|
| `memory.json` como `chave → { valor, em }` | Chave evita fatos conflitantes; a data ajuda a julgar se envelheceu (5.2, 5.4). |
| Ferramenta `lembrar` | O modelo decide o que guardar. A descrição diz quando usar e quando não usar (tópico 3). |
| `buildSystem()` | A montagem do contexto em um lugar: instruções, memória e resumo, delimitados com tags. |
| `system` só muda no início e na compactação | Fatos novos já estão no histórico. Mudar o system a cada turno quebraria o cache e os blocos de thinking (5.3). |
| "vale a conversa: atualize o fato" | Regra de precedência explícita para memória velha (5.4). |
| `messages` | A memória de curto prazo. É só um array que você reenvia. |
| `usage.input_tokens > COMPACT_AT` | Compactar por tokens, não por número de mensagens, e só depois do turno terminar. |
| `COMPACT_AT = 3_000` | Baixo de propósito, para ver acontecer em poucos turnos. |
| Transcrição só com texto em `compact()` | Thinking, `tool_use` e `tool_result` não ajudam o resumo e custam tokens. |
| Resumo anterior entra no próximo | Resumo rolante: o tamanho fica estável. |
| Pedido de resumo diz o que guardar | Decisões, perguntas em aberto e o que o usuário fazia por último (5.3). |
| `messages.length = 0` + `buildSystem()` | Resumo que substitui tudo: recomeça sem blocos de thinking antigos. A memória é relida do disco. |
| Compactação que falha mantém o histórico | Melhor um contexto grande do que um resumo cortado. |
| `/contexto` com `countTokens` | Ver o que o modelo vai ler é o primeiro passo para depurar. `countTokens` é gratuito. |

O código passou no type-check (`tsc --strict`) contra `@anthropic-ai/sdk@1.7.0`. O fluxo (chamada da ferramenta, `memory.json`, system congelado durante a sessão, compactação, `/contexto`) foi testado contra um servidor falso local que imita a API. Não foi executado contra a API real.

### Experimentos

1. **Sessões.** Converse, saia, entre de novo e pergunte "o que você sabe sobre mim?". Depois apague o `memory.json` e repita.
2. **Sem memória de longo prazo.** Remova a linha `<memoria_longo_prazo>` de `buildSystem()`. O que muda numa sessão nova? E na mesma sessão?
3. **Compactação na prática.** Converse até compactar, depois pergunte algo de um turno antigo. Compare com `COMPACT_AT = 100_000`.
4. **Memória por busca.** Salve 30 fatos e troque o "tudo no system" por RAG (tópico 4): embuta cada fato e traga só os 5 mais parecidos com a pergunta.
5. **Extração no fim.** Em vez da ferramenta `lembrar`, faça uma chamada ao sair (`/sair`) que extrai fatos do histórico em JSON (tópico 2). Qual das duas guarda coisas melhores?
6. **Ferramenta de esquecer.** Adicione `esquecer({ chave })`. Teste com "esqueça onde eu moro".
7. **Compaction do servidor.** Troque `compact()` pela compaction da API (`compact-2026-01-12`), com o limite mínimo permitido. Compare o resumo dela com o seu.
8. **Mensagem de sistema no meio.** Em vez de reconstruir o system, mande os fatos novos como `{ role: "system", content: "..." }` no fim do array. O que muda no `input_tokens` e no cache?

---

## Checklist do tópico

- [ ] Sei listar as peças do contexto de uma chamada e quanto cada uma custa.
- [ ] Sei por que mais contexto pode piorar a resposta, e não só o custo.
- [ ] Ordeno o contexto do que muda pouco para o que muda sempre, por causa do cache.
- [ ] Sei quando colocar informação antes e quando deixar atrás de uma ferramenta.
- [ ] Sei que a memória de curto prazo é o array reenviado, e que o custo total cresce com o quadrado dos turnos.
- [ ] Sei implementar memória de longo prazo: o que guardar, como escrever e como trazer de volta.
- [ ] Sei compactar por tokens, entre turnos, com um pedido de resumo que diz o que guardar.
- [ ] Trato o histórico como append-only e sei por que editar o meio quebra os blocos de thinking.
- [ ] Sei a diferença entre context editing (limpa) e compaction (resume) da API.
- [ ] Reconheço contexto demais, conflitante, velho, envenenado e faltando, e sei o que fazer em cada um.
- [ ] O chat lembra de mim entre sessões e compacta o próprio histórico.

## Referências

- Anthropic, *"Effective context engineering for AI agents"* (engineering blog, 2025). O texto que popularizou o termo: contexto como orçamento de atenção, recuperação sob demanda, compactação, notas estruturadas.
- Anthropic, documentação: *Context windows*, *Context editing*, *Compaction*, *Memory tool*, *Prompt caching* (platform.claude.com/docs).
- Liu et al., *"Lost in the Middle: How Language Models Use Long Contexts"* (2023). Posição da informação no contexto importa.
- Chroma Research, *"Context Rot: How Increasing Input Tokens Impacts LLM Performance"* (2025). Qualidade cai com o tamanho da entrada, bem antes do limite.
- Packer et al., *"MemGPT: Towards LLMs as Operating Systems"* (2023). Memória em camadas (contexto como RAM, armazenamento externo como disco), com o modelo movendo dados entre elas.
- Park et al., *"Generative Agents: Interactive Simulacra of Human Behavior"* (2023). Memória de longo prazo com recuperação por relevância, recência e importância.
