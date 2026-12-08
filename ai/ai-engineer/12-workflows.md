# 12. Padrões de workflow: o código decide os passos

Pré-requisitos: tópicos [1](01-how-llms-behave.md) a [8](08-evals-safety.md), principalmente o [2](02-prompting-structured-output.md) (structured output), o [6](06-agents.md) (agentes) e o [8](08-evals-safety.md) (evals). Código do tópico: [`12-workflows/workflows.ts`](12-workflows/workflows.ts)

## A ideia em uma frase

Entre "uma chamada só" e "um agente que decide tudo" existe um meio do caminho onde fica a maioria das features em produção: o **workflow**. Seu código define a sequência de passos, e o modelo faz cada passo. Este tópico mostra os cinco padrões que se repetem: **chaining**, **routing**, **parallelization**, **orchestrator-workers** e **evaluator-optimizer**.

> Analogia: uma cozinha de restaurante. O agente é um chef que inventa o prato na hora. O workflow é a linha de montagem: um corta, outro grelha, outro monta, e alguém confere o prato antes de sair. Para servir 500 pratos iguais por noite, a linha de montagem ganha: é previsível, barata e fácil de achar onde errou.

```
                         quem decide o próximo passo?
 ◀──────────────────────────────────────────────────────────────────▶
 seu código                                                   o modelo

 1 chamada     chaining     routing     paralelo     orquestrador     agente
               A → B → C    A → B|C     A + B + C    modelo divide,   loop com
                                                     workers fazem    ferramentas

 mais previsível, barato, fácil de testar    mais flexível, caro, imprevisível
```

Os nomes vêm do texto [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents), da Anthropic. Vale ler inteiro.

---

## 12.1 Workflow, agente e o meio do caminho

O tópico 6.1 já comparou os dois extremos. Aqui o ponto é: **não é uma escolha binária**. Uma feature pode ser um workflow com um passo agente dentro, ou um agente que chama um workflow como ferramenta.

| | Workflow | Agente |
|---|---|---|
| Quem decide os passos | Seu código (`if`, `for`, `Promise.all`) | O modelo, olhando cada resultado |
| Custo por execução | Quase fixo | Varia: 2 chamadas num caso, 9 no outro |
| Onde errou? | No passo X (cada passo tem entrada e saída) | Precisa ler o histórico inteiro |
| Testar | Cada passo com seu próprio eval | Só o resultado final, ou a trajetória |
| Quando o caso é novo | Quebra ou cai no "outro" | Se vira |

Regra: **comece pelo mais simples que resolve**. Uma chamada → workflow → agente. Só suba um degrau quando os evals mostrarem que o degrau de baixo não dá conta.

---

## 12.2 Prompt chaining: passos pequenos com um portão entre eles

Uma tarefa grande vira uma sequência de chamadas pequenas. A saída de uma é a entrada da próxima. **Entre os passos, seu código confere** se dá para seguir: é o *gate* (portão).

```
 ticket ─▶ [extrair: Haiku] ─▶ gate: o pedido existe? ──não──▶ "preciso do número do pedido"
                                    │ sim                       (sem chamar o Opus)
                                    ▼
                            [responder: Opus] ─▶ gate: pede senha? passou de 4 frases?
```

Por que funciona:

- **Cada passo é fácil.** Extrair 3 campos com structured output o Haiku faz bem e barato. Responder bem o cliente precisa do Opus. Uma chamada gigante fazendo as duas coisas paga Opus pela extração também.
- **O gate é código comum.** Conferir se o pedido existe no banco não precisa de modelo: é mais barato, mais rápido e não erra.
- **O erro fica localizado.** Se a resposta saiu errada, você olha a extração: o pedido veio certo? O assunto veio certo?

O custo: mais chamadas em sequência = mais latência. Use quando a precisão importa mais que alguns centésimos de segundo.

---

## 12.3 Routing: cada tipo de entrada vai para o caminho certo

Um passo classifica a entrada, e o código manda para um caminho especializado. No código, o assunto extraído (`trocas`, `frete`, `pagamentos`) escolhe **qual política entra no prompt**.

| Sem routing | Com routing |
|---|---|
| Um prompt com o manual inteiro e todas as regras | Um prompt curto com só a política do assunto |
| O modelo pode misturar regras de assuntos diferentes | O modelo só vê as regras que se aplicam |
| Mexer na regra de frete pode piorar respostas de troca | Cada caminho é testado e ajustado separado |

Routing também serve para **escolher o modelo** (barato ou forte; tema do tópico 9, ainda não escrito). Aqui é para **escolher o prompt e o contexto**. Dá para fazer os dois ao mesmo tempo.

O caminho `"outro"` é obrigatório: quando o classificador não reconhece o assunto, o workflow **não inventa**, encaminha para um humano.

---

## 12.4 Parallelization: dividir e votar

Duas formas de rodar chamadas ao mesmo tempo:

**Sectioning (dividir):** partes **independentes** da tarefa rodam em paralelo. No código, um rascunho de resposta passa por 3 checagens: política, dados sensíveis e tom. Cada checagem tem um prompt focado numa coisa só.

```
              ┌─▶ [respeita a política?] ──┐
 rascunho ────┼─▶ [pede dado sensível?]  ──┼─▶ algum ✗? bloqueia
              └─▶ [tom profissional?]    ──┘
 tempo total = o da checagem mais lenta, não a soma
```

Por que não uma chamada com as 3 perguntas? Um prompt com uma tarefa só acerta mais. E é assim que se monta um **guardrail** (proteção): checagens independentes da resposta, que não dependem do modelo que gerou ela "se comportar".

**Voting (votar):** a **mesma** pergunta várias vezes. Se as respostas concordam, confie. Se discordam, o caso é ambíguo: mande para um humano.

| Votos | O que fazer |
|---|---|
| 5/5 iguais | Segue automático |
| 3/5 | Ambíguo: humano decide, ou modelo mais forte |

Votar multiplica o custo pelo número de votos. Use com modelo barato e em decisões em que errar é caro (bloquear uma conta, aprovar um reembolso).

---

## 12.5 Orchestrator-workers: o modelo decide como dividir

No sectioning, as partes estavam fixas no código. Às vezes você **não sabe as partes de antemão**: depende da entrada. Aí um modelo (o **orquestrador**) olha a tarefa e decide como dividir. **Workers** fazem cada parte. Um **sintetizador** junta.

```
 9 tickets da semana ─▶ [orquestrador: Opus]  "divida em partes"
                              │
          ┌───────────────────┼───────────────────┐
          ▼                   ▼                   ▼
   [worker: entrega]   [worker: cobrança]   [worker: cupom]      ← Haiku, em paralelo,
    tickets 1, 5         tickets 2, 6         tickets 4, 7         cada um só com os seus
          └───────────────────┼───────────────────┘
                              ▼
                     [sintetizador: Opus] ─▶ relatório
```

A vantagem principal é o **contexto isolado** (tópico 5): cada worker vê só os tickets da sua parte. Com 9 tickets isso não importa. Com 900, um contexto só não daria conta.

É o mesmo desenho do "multi-agente" do tópico 6.5, com uma diferença: aqui o código controla o fluxo (planejar → executar → juntar), e o modelo só decide **o conteúdo** do plano. Cuidados:

- **Valide o plano.** O orquestrador pode citar um ticket que não existe ou esquecer um. O código filtra índices inválidos.
- **Limite o tamanho do plano** ("de 2 a 4 tarefas"). Sem limite, o orquestrador pode criar 15 workers.
- **Custa mais** que uma chamada só. Vale quando o trabalho é grande e as partes são de fato independentes.

---

## 12.6 Evaluator-optimizer: gerar, avaliar, corrigir

Um modelo gera. Outro avalia com uma **rubrica** (lista de critérios) e devolve os problemas. O gerador corrige. Repete até aprovar ou até o limite de rodadas.

```
 ticket ─▶ [gerador] ─▶ rascunho ─▶ [avaliador + rubrica] ──aprovado──▶ envia
              ▲                              │
              └──── "corrija: 1) ... 2) ..." ┘  (no máximo 3 rodadas, depois humano)
```

Funciona quando duas coisas são verdade:

1. **Dá para escrever o que é "bom"** em critérios verificáveis. "Cita o prazo exato da política" funciona. "Ficou bonito" não.
2. **O feedback ajuda.** Um humano, lendo os problemas apontados, conseguiria melhorar o texto? Então o modelo também consegue.

Cuidados:

- **Limite de rodadas sempre.** Sem limite, gerador e avaliador podem discordar para sempre.
- **O avaliador precisa do mesmo contexto** que o gerador tinha (política e pedido). Sem isso, ele não sabe se o prazo citado está certo.
- **Avaliador forte, gerador pode ser barato.** Achar um erro numa resposta pronta é mais fácil que escrever a resposta certa de primeira. Teste com `--fraco`: Haiku gera, Opus avalia.
- É o LLM-as-judge do tópico 8, mas **em produção**, a cada resposta, e não só no eval.

---

## 12.7 Como escolher e como comparar

| Situação | Padrão |
|---|---|
| A tarefa tem etapas fixas e conhecidas | Chaining |
| Entradas de tipos diferentes precisam de tratamentos diferentes | Routing |
| Várias checagens ou partes independentes | Parallelization (sectioning) |
| Decisão cara e ambígua | Parallelization (voting) |
| As partes dependem da entrada e o trabalho é grande | Orchestrator-workers |
| Existe um critério claro de qualidade e a 1ª versão costuma errar | Evaluator-optimizer |
| Os passos dependem do que for encontrado no caminho | Agente (tópico 6) |

A escolha não é por gosto: é por **eval**. O `npm run comparar` roda o mesmo atendimento de dois jeitos (workflow e agente com as ferramentas `consultar_pedido` e `ler_politica`) nos mesmos tickets, e compara acerto, chamadas, tokens, custo e tempo. Para um atendimento com assuntos conhecidos, o esperado é o workflow empatar no acerto e ganhar no resto. Se o agente acertar mais, os passos do seu workflow estão faltando algum caso.

---

## Rodando o código

```sh
cd 12-workflows
npm install
export ANTHROPIC_API_KEY=sk-ant-...
```

**Chaining + routing:**

```sh
npm run fluxo -- "Oi, recebi o pedido 1042 e me arrependi, quero devolver."
npm run fluxo -- "Quero devolver meu pedido"     # sem número: o gate responde sem chamar o Opus
```

```
1. extrair (claude-haiku-5-5): {"pedido":"1042","assunto":"trocas","irritado":false}
2. rotear: assunto "trocas" → política de trocas, pedido 1042 buscado no banco
3. responder (claude-opus-5-5): 412 tokens de entrada
4. gate final: ✓ passou

resposta:
O prazo de arrependimento é de 7 dias corridos após o recebimento, e seu pedido foi entregue em 15/11, há 10 dias. ...

2 chamadas | 1290 tokens | US$ 0.00412 | 4100 ms
```

**Paralelo:**

```sh
npm run paralelo
```

```
── sectioning: 3 checagens independentes, todas ao mesmo tempo ──
  ✗ política          1450 ms  Promete devolução após 20 dias sem defeito; a política só permite até 7 dias.
  ✗ dados sensíveis   1210 ms  Pede a senha da conta.
  ✓ tom               1330 ms  Educado, embora informal.
  tempo total: 1460 ms em paralelo (em sequência seria ~3990 ms)
  bloquear o rascunho? sim

── voting: a mesma classificação 5 vezes ──
  votos: {"media":3,"alta":2} → "media" com 3/5
  concordância baixa: caso ambíguo, manda para um humano decidir
```

**Orquestrador:**

```sh
npm run orquestrador
```

```
orquestrador (claude-opus-5-5) dividiu em 3 partes:
  • Entregas não recebidas  [tickets 1, 5]
  • Cobranças em dobro  [tickets 2, 6]
  • Cupom de primeira compra  [tickets 4, 7]
  worker "Entregas não recebidas": 98 tokens de entrada
  ...
```

**Avaliador:**

```sh
npm run refinar -- "O pedido 1043 consta entregue e não chegou! Que absurdo."
npm run refinar -- --fraco "O pedido 1043 consta entregue e não chegou! Que absurdo."
```

```
── rodada 1: rascunho ──
Fique tranquilo, isso acontece! Vamos resolver rapidinho para você. ...
avaliador: ✗ Não cita o prazo de 48 horas para abrir chamado | Não cita os 10 dias úteis da investigação | ...

── rodada 2: rascunho ──
Sinto muito pelo transtorno. Abra um chamado em até 48 horas ... investigação leva até 10 dias úteis.
avaliador: ✓ aprovado
```

**Workflow vs agente:**

```sh
npm run comparar
```

```
   1 workflow ✓ |  2 chamadas |   1290 tokens | US$ 0.00412 |   4100 ms
   1 agente   ✓ |  3 chamadas |   3820 tokens | US$ 0.01530 |   9800 ms
  ...
   5 workflow ✓ |  1 chamadas |    210 tokens | US$ 0.00003 |    900 ms
   5 agente   ✓ |  1 chamadas |    690 tokens | US$ 0.00610 |   3100 ms

workflow acertos 5/5 | 9 chamadas | 5200 tokens | US$ 0.01700
agente   acertos 5/5 | 14 chamadas | 17900 tokens | US$ 0.06400
```

Os números acima são ilustrativos. Os seus vão variar.

## Experimente

1. Rode `npm run fluxo` com um ticket sobre cupom. O que o gate faz com o assunto `"outro"`? O agente faria melhor?
2. Rode `npm run paralelo` 3 vezes. A votação dá sempre o mesmo resultado? Troque o ticket por um sem ambiguidade e veja a concordância subir.
3. No `orquestrador`, tire o "de 2 a 4 tarefas" do schema. Quantas partes ele cria agora? O relatório melhorou?
4. Rode `refinar -- --fraco` e conte as rodadas. Agora troque o avaliador para o Haiku. Ele ainda pega os erros?
5. Adicione ao `CASES` um ticket com **dois** assuntos ("cobrado em dobro E quero devolver"). Quem lida melhor: o workflow (que escolhe uma política só) ou o agente (que pode ler as duas)?
6. Junte os padrões: coloque as 3 checagens do `paralelo` como gate final do `fluxo`. Quanto isso soma de custo e de tempo?

## Resumo

- **Comece pelo mais simples:** uma chamada → workflow → agente. Suba só quando o eval mostrar que precisa.
- **Chaining:** passos pequenos, com gates de código entre eles. Erro fica localizado.
- **Routing:** cada tipo de entrada com seu prompt e contexto. Sempre tenha o caminho "outro".
- **Parallelization:** sectioning para partes independentes (tempo = a mais lenta); voting para decisões ambíguas.
- **Orchestrator-workers:** o modelo decide as partes, workers com contexto isolado. Valide e limite o plano.
- **Evaluator-optimizer:** rubrica clara + limite de rodadas. Avaliador forte, gerador pode ser barato.
- **Decida com eval:** mesmo caso, dois desenhos, compare acerto, custo e tempo.
