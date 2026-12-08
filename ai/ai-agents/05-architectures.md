# 5. Arquiteturas de agente: RAG agente, planner-executor, DAG e autocrítica

Pré-requisitos: lições [1](01-react.md) a [3](03-tool-design.md) e o tópico [12](../ai-engineer/12-workflows.md) do AI Engineer (workflows). Código da lição: [`05-architectures/arch.ts`](05-architectures/arch.ts)

Roadmap: *Agent Architectures* (RAG Agent, ReAct, Planner Executor, DAG Agents, Self-critique). Multi-agente fica para a [lição 6](06-multi-agent.md). Caso de uso: *data analysis*.

## A ideia em uma frase

Todas as arquiteturas usam as mesmas peças (modelo + ferramentas + loop). O que muda é **quando o modelo decide**: a cada passo (ReAct), uma vez no começo (planner-executor), uma vez no começo e depois só o código roda (DAG), ou depois de olhar o próprio resultado (autocrítica).

> Analogia: uma viagem. ReAct é dirigir sem roteiro, decidindo em cada esquina. Planner-executor é traçar o roteiro antes e seguir, refazendo se uma estrada estiver fechada. DAG é dividir as tarefas entre a família ("você compra os ingressos, eu reservo o hotel, ao mesmo tempo") e juntar tudo no fim. Autocrítica é conferir o roteiro antes de sair, e de preferência com o GPS (um teste), não só "de cabeça".

```
 ReAct            modelo → ferramenta → modelo → ferramenta → modelo → ... → resposta
 Planner-exec.    planejador → [passo 1: executor] → [passo 2: executor] → ... → (replaneja se falhar)
 DAG              planejador → onda 1: [v1 v2 v3 v4 v5 v6 d1] em paralelo → onda 2: [d2] → juntar
 RAG agente       modelo → busca → modelo → busca (com o que aprendeu) → ... → resposta
 Autocrítica      gera → critica/testa → corrige → critica/testa → ... (com limite)
```

---

## 5.1 RAG fixo vs RAG agente

O RAG do tópico 4 do AI Engineer busca **uma vez**, com a pergunta do usuário. Funciona quando a resposta está num trecho parecido com a pergunta. Quebra em dois casos que o código provoca de propósito:

- **Vocabulário diferente**: o usuário diz "a pessoa que comanda a unidade"; o documento diz "a loja Norte é gerida por".
- **Vários saltos (multi-hop)**: o prêmio diz qual loja → o quadro diz quem gerencia → a ficha diz o ano. Para buscar o 2º documento você precisa ter lido o 1º.

`npm run rag` roda os dois na mesma pergunta. A busca fixa traz o documento do prêmio e, por causa da palavra "desde", a ficha do **Diego** ("está na empresa desde 2021"): o modelo tem um trecho com cara de resposta e pode responder **2021, com confiança e errado**. O RAG agente busca "prêmio atendimento" → lê "Norte" → busca "gerente loja Norte" → lê "Júlia Matos" → busca "Júlia Matos" → 2018.

| | RAG fixo | RAG agente |
|---|---|---|
| Buscas | 1 | Quantas precisar |
| Chamadas ao modelo | 1 | 3 a 5 |
| Pergunta parecida com o documento | Acerta | Acerta (mais caro) |
| Multi-hop ou vocabulário diferente | Erra, às vezes com confiança | Acerta |

Comece pelo fixo. Passe para o agente quando o eval mostrar perguntas multi-hop errando.

---

## 5.2 Planner-executor

Um modelo **forte** escreve o plano inteiro (lista de passos). Um modelo **barato** executa cada passo com as ferramentas, vendo os resultados dos anteriores. Se um passo falha, o planejador refaz o plano **do ponto em que parou**.

Por que separar:

- **Custo:** o Opus pensa uma vez; o Haiku faz o trabalho braçal (um mini-loop por passo).
- **Contexto curto:** cada executor vê só o seu passo e os resultados anteriores, não o histórico de raciocínio de todo mundo.
- **Auditável:** o plano é um artefato. Dá para mostrar ao usuário antes de executar ("vou fazer estes 6 passos, ok?"), que é o "plan mode" de agentes de código.

O ponto fraco: **o plano envelhece**. Se o passo 2 descobre algo que muda o resto, o executor não pode mudar o plano; só o replanejamento resolve. Por isso o código tem `FALHOU:` e um limite de 2 replanejamentos.

---

## 5.3 DAG: planejar tudo, executar sem o modelo

O planejador devolve um **grafo**: cada nó é uma chamada de ferramenta com argumentos fixos e a lista de nós de que depende. O código ordena o grafo em **ondas** (algoritmo de Kahn) e roda cada onda com `Promise.all`. O modelo só volta no fim, para juntar os resultados. É a ideia do [LLMCompiler](https://arxiv.org/abs/2312.04511).

`npm run ondas` (sem API) mostra o escalonador:

```
ondas: [v1 v2 v3 d1] → [d2]
tempo com 400 ms por ferramenta: em ondas ≈ 800 ms; em sequência ≈ 2000 ms
ciclo: ✗ ciclo entre: a, b
dependência que não existe: ✗ nó a depende de "z", que não existe
```

O plano vem do modelo, então **valide antes de rodar**: ciclo e dependência inexistente são os dois erros que o planejador comete. O código detecta os dois antes de chamar qualquer ferramenta.

O limite do DAG estático: **os argumentos são fixos na hora de planejar**. A tarefa pede "o gerente da loja que mais cresceu". Para buscar isso com argumento fixo, o planejador precisaria saber a resposta antes de ver as vendas. O que ele costuma fazer: buscar os gerentes de **todas** as lojas (mais ferramentas, mas tudo em paralelo). Quando nem isso dá (o próximo passo depende de um **valor**), volta o ReAct ou o replanejamento.

---

## 5.4 Comparando na mesma tarefa

`npm run comparar` roda react, plano e dag na mesma tarefa (vendas de 3 lojas, crescimento, meta, gerente), com 400 ms de latência por ferramenta:

```
react  ✓ | 4 chamadas ao modelo | 8 ferramentas | 21400 tokens | US$ 0.1100 |  9800 ms
plano  ✓ | 15 chamadas ao modelo | 9 ferramentas | 30100 tokens | US$ 0.0420 | 21500 ms
dag    ✓ | 2 chamadas ao modelo | 9 ferramentas |  6900 tokens | US$ 0.0510 |  6100 ms
```

Os números são ilustrativos. Os seus vão variar.

| | ReAct | Planner-executor | DAG |
|---|---|---|---|
| O modelo decide | A cada passo | No começo (e ao replanejar) | No começo |
| Paralelismo | O que o modelo pedir junto | Nenhum (passo a passo) | Tudo que não depende de nada |
| Adapta ao que descobre | Sim | Só replanejando | Não |
| Melhor para | Tarefas exploratórias | Tarefas longas, plano que vale mostrar | Muitas consultas independentes |

Repare que o ReAct com o Opus atual **já pede várias ferramentas no mesmo passo** (chamadas paralelas): parte da vantagem do DAG o tool use nativo já entrega.

---

## 5.5 Autocrítica: com ou sem sinal externo

O modelo (Haiku, para errar mais) escreve uma função que converte duração ISO 8601 em segundos. Testes escondidos cobrem casos de borda (semanas, frações, `PT` vazio, mês recusado). Três jeitos de melhorar, todos com no máximo 3 rodadas:

| Modo | De onde vem o feedback | O que costuma acontecer |
|---|---|---|
| `autocritica` | O próprio modelo lê o código, sem rodar | Aponta problemas genéricos; às vezes "corrige" o que estava certo |
| `testes` | As falhas dos testes | Sobe a cada rodada: o erro é concreto (`PT1.5S: esperado 1.5, veio 0`) |
| `reflexion` | Falhas + uma reflexão escrita pelo modelo, guardada e repetida nas próximas tentativas ([Shinn et al., 2023](https://arxiv.org/abs/2303.11366)) | Parecido com `testes` em 3 rodadas; ajuda mais em tarefas longas, em que o mesmo erro volta |

```
autocritica rodadas: 6/10 → 6/10 → 7/10 | 6 chamadas ao modelo | ...
testes      rodadas: 6/10 → 9/10 → 10/10 | 3 chamadas ao modelo | ...
reflexion   rodadas: 6/10 → 9/10 → 10/10 | 5 chamadas ao modelo | ...
            reflexão: Eu tratei só dias, horas, minutos e segundos inteiros. Regra: aceitar W e frações, e lançar erro para M antes do T.
```

Os números são ilustrativos. Os seus vão variar.

A lição é a mesma do ToT (lição 2): **gerar é fácil, avaliar bem é o gargalo**. Autocrítica sem sinal externo é o modelo avaliando a si mesmo com o mesmo conhecimento que gerou o erro. Testes, um compilador, um validador de schema ou uma consulta ao banco são avaliadores melhores. O evaluator-optimizer do tópico 12 do AI Engineer fica no meio: outro modelo com uma rubrica.

---

## Rodando o código

```sh
cd 05-architectures
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
```

```sh
npm run ondas         # sem API
npm run rag
npm run react
npm run plano
npm run dag
npm run comparar
npm run refletir
```

```
── RAG fixo (1 busca com a pergunta) ──
  trecho: Prêmio de atendimento 2026: a loja Norte venceu, com nota 9,4 na pesquisa com clientes.
  trecho: Diego Alves está na empresa desde 2021.
  resposta: A loja Norte venceu o prêmio, mas os trechos não dizem quem a gerencia nem desde quando.

── RAG agente (a busca é uma ferramenta) ──
    buscar_docs({"consulta":"prêmio atendimento"})
    buscar_docs({"consulta":"gerente loja Norte"})
    buscar_docs({"consulta":"Júlia Matos"})
  resposta: Júlia Matos, gerente da loja Norte (vencedora do prêmio), trabalha na empresa desde 2018.
```

## Experimente

1. Rode `npm run rag` algumas vezes. O RAG fixo responde "2021" (errado e confiante) ou admite que falta informação? O que no system prompt decide isso?
2. Reescreva a pergunta usando as palavras dos documentos ("gerente da loja", "entrou na empresa"). O RAG fixo passa a acertar?
3. No `planExecute`, mande um executor falhar de propósito no passo 2 (por exemplo, tire a ferramenta `vendas` dele). O replanejamento acontece? O plano novo faz sentido?
4. Rode `npm run dag` 3 vezes e olhe as ondas. O planejador busca o gerente de todas as lojas ou tenta adivinhar qual cresceu mais?
5. Troque `TOOL_LATENCY_MS` para 0 e rode `npm run comparar`. O DAG ainda ganha no tempo?
6. No `refletir`, troque o gerador para o Opus. A diferença entre os três modos diminui? Por quê?

## Resumo

- **Mesmas peças, decisões em momentos diferentes:** a cada passo (ReAct), no começo (plano, DAG), depois do resultado (autocrítica).
- **RAG agente** busca quantas vezes precisar: resolve multi-hop e vocabulário diferente, a mais chamadas.
- **Planner-executor:** planejador forte, executor barato, replanejar quando falhar. O plano é um artefato que dá para mostrar.
- **DAG:** planejar tudo e rodar em ondas paralelas. Valide o grafo (ciclo, dependência) antes. Não serve quando o próximo passo depende de um valor.
- **Autocrítica precisa de sinal externo.** Testes > modelo revisando a si mesmo. Reflexion guarda a lição entre tentativas.
