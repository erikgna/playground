# 6. Multi-agentes: supervisor, subagentes e handoff

Pré-requisitos: lições [3](03-tool-design.md) e [5](05-architectures.md), e o tópico [12.5](../ai-engineer/12-workflows.md) do AI Engineer (orchestrator-workers). Código da lição: [`06-multi-agent/multi.ts`](06-multi-agent/multi.ts)

Roadmap: *Agent Architectures → Multi-Agents*. Também o *Context isolation and multi-agent context sharing* do roadmap de Prompt & Context Engineering.

## A ideia em uma frase

Multi-agente não é "mais inteligência": é **dividir o contexto**. Cada agente tem o próprio histórico, o próprio prompt e as próprias ferramentas. Isso resolve dois problemas reais (material demais para um contexto só, e conversas que mudam de especialista) e cria um novo: **o que um agente passa para o outro é um resumo, e resumo perde informação**.

> Analogia: um sócio pede a três estagiários que leiam, cada um, a pasta de um fornecedor e tragam uma página. O sócio decide lendo três páginas, não trezentas. Funciona se o estagiário souber o que importa. Se a página vier com "preço competitivo" em vez de "R$ 39.000 e multa de 40%", o sócio decide mal sem saber por quê.

```
 A) SUPERVISOR (agents as tools)                  B) HANDOFF (a conversa muda de dono)

            [supervisor: Opus]                     👤 ─▶ [triagem] ─transferir─▶ [financeiro]
      analisar_fornecedor × 3 (paralelo)                                  │ estorna c2
     ┌───────────┼───────────┐                                          └─transferir─▶ [técnico]
 [sub-alfa]  [sub-beta]  [sub-gama]   ← Haiku, contexto                              │
  lê 3 docs   lê 3 docs   lê 3 docs     NOVO e isolado                     "atualize para 4.2.0"
     └── resumo ── resumo ── resumo ──▶ supervisor decide        mesmo histórico, outro prompt e ferramentas
```

---

## 6.1 Quando dividir (e quando não)

O texto da Anthropic sobre o [sistema de pesquisa multi-agente](https://www.anthropic.com/engineering/multi-agent-research-system) e o da Cognition, [Don't build multi-agents](https://cognition.ai/blog/dont-build-multi-agents), parecem discordar, mas dizem a mesma coisa de lados opostos:

| Divide bem | Divide mal |
|---|---|
| Partes **independentes** (um fornecedor não muda a análise do outro) | Partes que dependem de **decisões** das outras (código: o subagente A escolhe um formato, o B escolhe outro) |
| Muita **leitura**, pouca escrita | Muita escrita coordenada |
| O resultado de cada parte cabe num **resumo** | O detalhe importa e não dá para resumir |
| Dá para rodar em **paralelo** | Precisa ser sequencial de qualquer jeito |

Regra do tópico 6 do AI Engineer, que continua valendo: **comece com um agente**. Divida quando o eval mostrar que o contexto ficou grande demais, ou o tempo, longo demais.

---

## 6.2 Supervisor com subagentes

No código, para o supervisor, cada subagente é **só uma ferramenta** (`analisar_fornecedor`). Por dentro, essa ferramenta roda um agente completo com um **contexto novo e vazio**: lê os 3 documentos de um fornecedor e devolve um resumo. O supervisor nunca vê o texto bruto.

O que medir (o `Meter` do código):

| Métrica | Agente único | Supervisor |
|---|---|---|
| **Maior contexto** de uma chamada | Cresce com tudo que foi lido (~20 mil tokens e subindo a cada passo) | ~7 mil por subagente; o supervisor vê só os resumos |
| Tokens totais | Reenvia os documentos lidos **em cada passo seguinte** | Cada subagente reenvia só os seus |
| Tempo | Leituras em sequência ou em poucos passos | Subagentes em paralelo |
| Quem lê | O modelo caro (Opus) | O barato (Haiku); o Opus só decide |
| Risco | "Perdido no meio" num contexto grande | Telefone sem fio (próxima seção) |

`npm run corpus` (sem API) mostra o material: 9 documentos de ~2.100 tokens, com o fato decisivo no meio de 50 cláusulas de rotina. Com ~20 mil tokens, o Opus dá conta sozinho: aqui o ganho do supervisor é custo e tempo. Com 200 documentos, seria também o que cabe ou não cabe.

### Isolamento de contexto é isolamento de permissão

`readDoc(id, scope)` confere o escopo **no código**: o subagente da beta não lê os documentos da gama, mesmo que peça. Cada subagente recebe só as ferramentas e os dados da sua parte. Se um documento da gama tivesse um prompt injection, ele contaminaria só o subagente da gama, e o que sai dele é um resumo de no máximo N palavras, não uma instrução.

---

## 6.3 O telefone sem fio

O resumo é o **contrato** entre os agentes. `PALAVRAS=25 npm run supervisor` aperta o limite de 120 para 25 palavras. O `factRecall` confere 6 fatos-chave na resposta final (os 3 preços, a multa de 40% da beta, o lucro da alfa, a recuperação judicial da gama):

```
unico          fatos 6/6 | 11 chamadas |  98400 tokens | maior contexto  21900 | US$ 0.4200 | 31000 ms
supervisor     fatos 6/6 | 10 chamadas |  52100 tokens | maior contexto   7400 | US$ 0.0280 | 14000 ms
supervisor-25  fatos 4/6 | 10 chamadas |  47300 tokens | maior contexto   7300 | US$ 0.0230 | 12500 ms
               faltou: alfa: Lucro líquido de R$ 3,2 milhões… | beta: Rescisão antes de 36 meses…
```

Os números são ilustrativos. Os seus vão variar.

Com 25 palavras, o subagente da beta escolhe entre o preço e a multa, e o supervisor recomenda a beta (mais barata) **sem saber da multa**. A resposta final parece ótima. Só o eval de fatos mostra o que se perdeu. Como evitar:

- **Peça um formato** no resumo: "números exatos e qualquer risco". Sem isso, o subagente escreve "preço competitivo".
- **Diga ao subagente o foco** (o parâmetro `foco` da ferramenta): ele sabe o que o supervisor vai decidir.
- **Meça fatos-chave** que precisam sobreviver até a resposta final, como no código.

---

## 6.4 Handoff: a conversa muda de dono

Outro problema, outro padrão. No atendimento, o cliente fala com **um** agente de cada vez, e o assunto muda no meio ("fui cobrado duas vezes **e** o app fecha sozinho"). Não existe supervisor: o agente ativo chama a ferramenta `transferir` e sai de cena.

| | Supervisor | Handoff |
|---|---|---|
| Quem fala com o usuário | Sempre o supervisor | O agente ativo (muda) |
| O que o próximo agente recebe | Uma tarefa nova (contexto vazio) | **O histórico inteiro** |
| O que muda na troca | Tudo | Só o system prompt e as ferramentas |
| Ferramentas | Cada um com as suas | Cada um com as suas (o técnico não estorna) |
| Risco | Telefone sem fio | Ping-pong: A transfere para B, que devolve para A |

No código, a troca é só `active = next`: o mesmo array `messages` vai para a próxima chamada, com outro `system` e outras `tools`. O cliente não repete nada. O freio contra ping-pong é um limite de transferências (depois de 4, encaminha para um humano).

É o padrão do OpenAI Swarm / Agents SDK. Note que o histórico herdado tem `tool_use` de ferramentas que o agente atual **não tem** (o técnico vê o `estornar` do financeiro). A API aceita, porque o resultado já está no histórico.

---

## Rodando o código

```sh
cd 06-multi-agent
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
```

```sh
npm run corpus                  # sem API
npm run unico
npm run supervisor
PALAVRAS=25 npm run supervisor
npm run comparar
npm run handoff
```

```
👤 Fui cobrado duas vezes pelo pedido de ontem e agora o app fecha sozinho quando abro.

   ⇢ [triagem] transfere para financeiro: cobrança duplicada (há também um problema técnico)
   · [financeiro] cobrancas({}) → [{"id":"c1","valor":59.9,...},{"id":"c2","valor":59.9,...}]
   · [financeiro] estornar({"id":"c2"}) → estorno de c2 feito; cai em até 5 dias úteis
🤖 [financeiro] Estornei a cobrança duplicada de R$ 59,90; o valor volta em até 5 dias úteis. Vou te passar para o técnico ver o app.
   ⇢ [financeiro] transfere para tecnico: app fecha ao abrir
   · [tecnico] status_app({}) → {"servidores":"ok","versao_minima":"4.2.0",...}
🤖 [tecnico] Os servidores estão normais. Versões abaixo da 4.2.0 fecham ao abrir: atualize o app na loja e tente de novo.

transferências: triagem→financeiro, financeiro→tecnico | 6 chamadas | 14800 tokens
```

## Experimente

1. Rode `npm run comparar`. Qual a razão entre o "maior contexto" do único e o do supervisor? E entre os custos?
2. Tire do prompt do subagente o "com os números exatos". O supervisor ainda consegue comparar preços?
3. Mude o `foco` para algo errado de propósito (edite o `subagent` para ignorar o foco e mandar "resuma"). Que fato some primeiro?
4. No supervisor, deixe o subagente ler os documentos de **todos** os fornecedores (troque `[fornecedor]` por `[...SUPPLIERS]` nas duas linhas do `subagent`: `readTools` e `readDoc`). Ele respeita o foco, ou começa a comparar sozinho?
5. Rode `npm run handoff -- "quero cancelar minha conta"`. Nenhum especialista cuida disso: o que a triagem faz? Acontece ping-pong?
6. No handoff, faça o especialista receber **só a última mensagem** em vez do histórico. O que o cliente precisa repetir?

## Resumo

- **Multi-agente = dividir o contexto**, não somar inteligência. Cada agente tem histórico, prompt e ferramentas próprios.
- **Supervisor + subagentes:** para muito material com partes independentes. Mede-se o **maior contexto**, não só o total.
- **Isolamento de contexto também é de permissão:** cada subagente só lê a sua parte (conferido no código).
- **O resumo é o contrato:** peça formato e foco, e meça fatos-chave até a resposta final. Resumo curto demais = telefone sem fio.
- **Handoff:** a conversa muda de dono, o histórico vai junto, prompt e ferramentas mudam. Limite as transferências.
- **Comece com um agente.** Divida quando o eval mostrar contexto grande demais ou tempo longo demais.
