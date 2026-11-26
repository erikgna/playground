# 13. Modelos de raciocínio: pensar antes de responder

Pré-requisitos: tópicos [1](01-how-llms-behave.md) a [12](12-workflows.md), principalmente o [2](02-prompting-structured-output.md) (seção 2.3, effort), o [9](09-production.md) (custo e latência) e o [8](08-evals-safety.md) (evals). Código do tópico: [`13-reasoning/reasoning.ts`](13-reasoning/reasoning.ts)

## A ideia em uma frase

Os modelos atuais **pensam antes de responder**: geram um raciocínio interno (o *thinking*) e só depois escrevem a resposta. Esse pensamento é feito de **tokens de saída**: você paga por ele e espera por ele. Este tópico mostra como controlar quanto o modelo pensa, como ver o que ele pensou e como medir quando isso vale o custo.

> Analogia: uma prova com folha de rascunho. Para "quanto é 2+2" ninguém usa o rascunho. Para um problema com pegadinha, o rascunho é o que separa o certo do errado. Só que aqui cada linha de rascunho é cobrada, e o aluno só entrega a prova depois de terminar o rascunho.

```
 pergunta ─▶ [ thinking: tokens de saída, cobrados, invisíveis por padrão ] ─▶ [ resposta ]
              └──────────────── a tela fica parada aqui ────────────────┘      └ 1º texto
```

---

## 13.1 Thinking nativo vs "pense passo a passo" no prompt

No tópico 2.3 vimos que deixar o modelo escrever o raciocínio antes da resposta melhora o resultado. Antes, isso se fazia no prompt ("pense passo a passo"). Hoje o modelo faz sozinho, num bloco separado:

| | "Pense passo a passo" no prompt | Thinking nativo |
|---|---|---|
| Onde aparece | No meio da resposta, misturado | Num bloco `thinking` separado da resposta |
| Treinamento | O modelo improvisa | O modelo foi treinado para pensar assim |
| Você vê | Tudo | Por padrão nada; com `display: "summarized"`, um resumo |
| Custo | Tokens de saída | Tokens de saída (mesmo preço) |
| Precisa tirar da resposta | Sim (parsing) | Não: a resposta vem limpa |

Com o thinking nativo, pedir "pense passo a passo" no prompt é redundante. O que ainda vale escrever no prompt é **o que** considerar ("confira as datas antes de aplicar a regra"), não **que** pense.

---

## 13.2 O que a API deixa controlar

São três controles:

| Controle | Para que serve | Exemplo |
|---|---|---|
| `output_config.effort` | **Quanto** o modelo pensa (e quão completa é a resposta) | `low`, `medium`, `high`, `xhigh`, `max` |
| `thinking.type` | Ligar ou desligar (onde o modelo permite) | `adaptive`; para desligar, `disabled` ou `between_tools`, conforme o modelo (tabela abaixo) |
| `thinking.display` | Se você **vê** um resumo do pensamento | `summarized` ou `omitted` (padrão) |

Cada modelo tem regras diferentes (nov/2026):

| Modelo | Desligar o thinking | Effort padrão |
|---|---|---|
| Claude Opus 5.5 | **Não dá**: `disabled` retorna erro 400. Use effort `low` | `medium` |
| Claude Sonnet 5.5 | Com `{ type: "between_tools" }`, só com effort `high` ou menor | `high` |
| Claude Haiku 5.5 | Com `{ type: "disabled" }`, só com effort `high` ou menor | `medium` |

Três coisas que pegam quem leu material antigo:

- **`budget_tokens` acabou.** Antes você dizia "pense no máximo 8.000 tokens". Nos modelos atuais isso dá erro 400. O modelo decide quanto pensar (`adaptive`) e você ajusta pelo effort.
- **`display` não muda o preço.** Com `omitted`, o modelo pensa do mesmo jeito e você paga do mesmo jeito: só não vê.
- **O resumo não é o pensamento.** Com `summarized` vem um resumo; o raciocínio bruto nunca é devolvido. Não trate o resumo como uma explicação exata de por que o modelo respondeu aquilo.

Para saber quanto foi pensamento, olhe `usage.output_tokens_details.thinking_tokens`. O `output_tokens` continua sendo o total cobrado (pensamento + resposta).

---

## 13.3 Custo e latência

O thinking é **saída**, e saída é a parte cara e lenta (tópico 9.1):

- **Custo:** no Opus, 1.000 tokens de thinking custam US$ 0,02. Num problema difícil com effort `high`, o pensamento pode ser 10x maior que a resposta.
- **Latência:** o usuário só vê o primeiro texto **depois** que o pensamento acaba. Com streaming, a tela fica parada esse tempo todo.

O que fazer com a tela parada:

| Opção | Quando |
|---|---|
| Effort menor | A tarefa não precisa de tanto raciocínio (meça!) |
| Mostrar o resumo do pensamento em streaming (`display: "summarized"`) | Chat, onde ver "o que está fazendo" acalma o usuário |
| Um indicador "pensando..." | Sempre: o mínimo |
| Thinking desligado (Haiku/Sonnet) | Classificação, extração, respostas diretas, alto volume |

E o efeito no cache (tópico 9.2): **mudar o effort no meio da conversa invalida o cache das mensagens**. Escolha o effort por rota (classificar = `low`, raciocinar = `high`) e mantenha estável dentro da conversa. (Existe um recurso em beta para mudar o effort por mensagem sem perder o cache, mas o caminho simples é não mudar.)

---

## 13.4 Quando pensar ajuda (e quando só gasta)

| Tarefa | Thinking ajuda? |
|---|---|
| Classificar sentimento, extrair campos, resumir texto curto | Quase nada. Use `low` ou desligue |
| Fato direto ("qual o prazo de troca?") | Pouco |
| Contas com várias etapas, datas, regras que se combinam | Muito |
| Problemas com pegadinha (o caracol, o "R$ 1,10") | Muito: a resposta intuitiva é errada |
| Código, planejamento, agentes com muitos passos | Muito: use `high` ou `xhigh` |

Mas a tabela é um palpite. **A resposta certa vem do seu eval.** O `npm run esforco` roda os mesmos 6 problemas com `low`, `medium` e `high`, e mostra acerto, tokens de thinking, tempo e custo de cada um. O padrão que costuma aparecer:

- Nos problemas fáceis, os três acertam, e o `high` só gasta mais.
- Nos difíceis, o `low` às vezes erra, e o ganho do `medium` para o `high` é menor que o do `low` para o `medium`.

Antes de trocar para um modelo maior porque "errou", teste **o mesmo modelo com effort maior**. E o contrário: antes de montar uma cascata de modelos (tópico 9.3), teste **o modelo forte com effort `low`**.

Compare o **custo por tarefa resolvida**, não por chamada. Uma resposta barata e errada não é barata.

---

## 13.5 Thinking com ferramentas

Num loop de ferramentas (tópicos 3 e 6), o modelo pensa **a cada passo**: pensa, chama uma ferramenta, recebe o resultado, pensa de novo com o resultado na mão, chama a próxima ou responde. É o *interleaved thinking* (pensamento intercalado).

```
 passo 1: [thinking: "preciso dos itens e do valor pago"] [tool_use consultar_pedido]
 passo 2: [thinking: "pagou 237,22; agora a regra"]       [tool_use ler_politica]
 passo 3: [thinking: "proporção 79,80/269,70..."]          [text: "Você recebe R$ 70,19"]
```

A regra que importa: **os blocos de thinking fazem parte do histórico**. Devolva `msg.content` inteiro, exatamente como veio:

- **Não tire** os blocos de thinking para "economizar". A API usa eles para manter o raciocínio entre os passos.
- **Não edite** mensagens antigas que têm thinking. Os blocos ficam presos à conversa que os gerou: editar o histórico invalida o raciocínio guardado ali.
- **Trocar de modelo no meio** (ex.: modelo reserva do tópico 9.5): o novo modelo descarta os blocos que não consegue ler, sem erro e sem cobrança. A conversa segue, mas sem o raciocínio anterior.

Se o seu código já fazia `messages.push({ role: "assistant", content: msg.content })` (tópico 6), já está certo.

---

## 13.6 Thinking nos evals

O effort é **mais um parâmetro da versão** do app, como o prompt e o modelo (tópico 8.4):

- Rode o eval com cada effort que você considera. Guarde acerto, custo e latência p50/p90.
- Mudou o effort? É uma mudança de versão: rode o eval de regressão.
- Registre `thinking_tokens` no tracing (tópico 8.5). Um pico de thinking num tipo de pergunta mostra onde o modelo está "sofrendo": muitas vezes um prompt mais claro ou uma ferramenta melhor resolve mais barato que um effort maior.

---

## Rodando o código

```sh
cd 13-reasoning
npm install
export ANTHROPIC_API_KEY=sk-ant-...
```

**Ver o pensamento:**

```sh
npm run ver                     # o problema do caracol
npm run ver -- "Um taco e uma bola custam R\$ 1,10. O taco custa R\$ 1,00 a mais que a bola. Quanto custa a bola?"
```

```
[pensando] Vou simular dia a dia. No fim do dia 1 está em 3 m, à noite volta para 1 m... A pegadinha: no dia
em que chegar a 20 m de dia, ele sai e não escorrega mais. No início do dia 18 está em 17 m...

[resposta] Ele sai do poço no 18º dia. ...

tokens de saída: 1480 (1310 de thinking, 170 de resposta)
o resumo mostrado tem 620 caracteres; você pagou pelos 1310 tokens do pensamento completo
1º resumo do pensamento: 1100 ms | 1º texto da resposta: 9800 ms | fim: 11200 ms
custo: US$ 0.03004
```

**Effort:**

```sh
npm run esforco
```

```
── claude-opus-5-5 effort low ──
  ✓ sentimento   resposta      1 | pensou     0 de    12 tokens | 1º texto   1300 ms | fim   1400 ms | US$ 0.00041
  ✓ conta        resposta    391 | pensou    40 de    70 tokens | 1º texto   1900 ms | fim   2100 ms | US$ 0.00160
  ✗ caracol      resposta     17 | pensou   120 de   190 tokens | 1º texto   2600 ms | fim   3200 ms | US$ 0.00420
  ...
── resumo ──
  claude-opus-5-5 effort low     5/6 certas | thinking    900 | US$ 0.01800 | média 2600 ms
  claude-opus-5-5 effort medium  6/6 certas | thinking   4200 | US$ 0.08900 | média 6800 ms
  claude-opus-5-5 effort high    6/6 certas | thinking   9100 | US$ 0.18700 | média 13400 ms
```

**Desligado vs ligado:**

```sh
npm run desligado
```

```
── resumo ──
  claude-haiku-5-5 thinking desligado  3/6 certas | thinking      0 | US$ 0.00030 | média 900 ms
  claude-haiku-5-5 thinking adaptive   6/6 certas | thinking   5200 | US$ 0.00290 | média 5100 ms
```

**Com ferramentas:**

```sh
npm run ferramentas
```

```
passo 1 (210 tokens de thinking):
  [thinking] Preciso dos itens do pedido 1042 e de quanto foi pago, e da regra de devolução parcial…
  [tool_use] consultar_pedido({"numero":"1042"})
  [tool_use] ler_politica({"assunto":"devolucao_parcial"})

passo 2 (380 tokens de thinking):
  [thinking] Itens devolvidos somam 79,80 de 269,70. Valor pago 237,22. 237,22 × 79,80 / 269,70 = 70,19…
  [text] Você vai receber R$ 70,19 ...
```

Os números acima são ilustrativos. Os seus vão variar.

## Experimente

1. Rode `npm run ver` com "quanto é 2+2?". Quantos tokens de thinking? E com o problema dos divisores?
2. Em `npm run esforco`, ache um problema em que o `low` erra. Reescreva só a pergunta (mais clara, sem mudar o effort). O `low` passa a acertar?
3. No `esforco`, adicione `"xhigh"` à lista. O ganho em acerto pagou o custo extra?
4. Em `npm run desligado`, quais problemas o Haiku sem thinking errou? A resposta errada é a "intuitiva" (o caracol no dia 20, a bola a 10 centavos)?
5. Em `seeDemo`, troque `display: "summarized"` por `"omitted"`. O `thinking_tokens` muda? E o custo?
6. Pegue o eval do tópico 8 e rode com effort `low` e `high`. Qual você colocaria em produção?

## Resumo

- **Thinking = tokens de saída** gerados antes da resposta: cobrados e esperados, mesmo quando você não vê.
- **Effort controla quanto pensar.** No Opus 5.5 o thinking não desliga; o padrão é `medium`. `budget_tokens` não existe mais.
- **`display: "summarized"`** mostra um resumo (não o pensamento bruto); não muda o custo.
- **Latência:** o 1º texto só chega depois do pensamento. Mostre progresso ou baixe o effort.
- **Com ferramentas:** o modelo pensa a cada passo. Devolva `msg.content` inteiro, não edite o histórico.
- **Decida com eval:** o mesmo modelo com outro effort antes de trocar de modelo. Custo por tarefa resolvida.
