# 1. ReAct à mão: o agente antes do tool use nativo

Pré-requisitos: tópicos [3](../ai-engineer/03-tool-function-calling.md) e [6](../ai-engineer/06-agents.md) do AI Engineer. Código da lição: [`01-react/react.ts`](01-react/react.ts)

Roadmap: *AI Agents 101 → Agent Loop* (percepção, raciocínio, ação, observação), *Architectures → ReAct*, *Building Agents → Manual (from scratch)*: chamadas diretas, loop, **parsing da saída do modelo**, **erros e rate limit**.

## A ideia em uma frase

O ReAct ([Yao et al., 2022](https://arxiv.org/abs/2210.03629)) faz o modelo alternar **Pensamento → Ação → Observação** em texto puro, e o seu código lê esse texto para decidir o que rodar. Todo agente era assim antes do tool use nativo. Escrever um à mão mostra o que a API nativa resolve: **parsing**, **parar antes da observação** e **casar cada ação com seu resultado**.

> Analogia: o tool use nativo é um formulário com campos. O ReAct em texto é uma carta escrita à mão: tudo pode estar lá, mas alguém precisa ler e entender, e às vezes a letra é ruim.

```
 Pergunta ─▶ modelo escreve:                       seu código:
             Pensamento: preciso da população       │
             Ação: cidade: Curitiba ──────────────▶ parser ─▶ cidade("Curitiba")
             ✂ stop_sequence "Observação:"                         │
             ◀──────────── "Observação: {populacao: 1770000, ...}" ┘
             Pensamento: agora a conta
             Ação: calcular: 1770000/435 ─────────▶ parser ─▶ calcular(...)
             ...
             Resposta final: ~4.069 hab/km² ──────▶ parser ─▶ fim
```

---

## 1.1 As 4 fases do loop

O roadmap divide o loop em quatro fases. Elas existem nos dois jeitos (texto e nativo), só mudam de lugar:

| Fase | ReAct em texto | Tool use nativo |
|---|---|---|
| **Percepção** (entrada) | `Pergunta: ...` + `Observação: ...` como texto do usuário | Mensagem do usuário + blocos `tool_result` |
| **Raciocínio e plano** | Linha `Pensamento:` que você pede no prompt | Thinking nativo (ou texto antes do `tool_use`) |
| **Ação** | Linha `Ação: ferramenta: entrada`, que **você** precisa achar no texto | Bloco `tool_use` com `name`, `input` (JSON validado) e `id` |
| **Observação e reflexão** | Você escreve `Observação:` na próxima mensagem | Você devolve `tool_result` com o mesmo `tool_use_id` |

O `Pensamento:` do ReAct é raciocínio **visível e escrito no formato que você pediu**. O thinking nativo dos modelos atuais faz o mesmo papel, mas o modelo foi treinado para ele. Com o Opus 5.5 o thinking não desliga: no modo texto ele pensa duas vezes (no thinking e no `Pensamento:`), e isso aparece nos tokens.

---

## 1.2 O parser: onde o ReAct em texto sofre

O modelo pode escrever qualquer coisa. Rode `npm run parser` para ver o parser contra 8 saídas reais de modelo:

| Saída do modelo | O que o parser faz | Por quê |
|---|---|---|
| `**Ação:** cidade: Manaus` | Aceita (remove o negrito) | Modelos adoram Markdown |
| Tudo dentro de ` ``` ` | Aceita (remove a cerca) | Idem |
| Duas linhas `Ação:` | Roda **só a 1ª** e avisa | A 2ª foi escrita sem ver o resultado da 1ª |
| `Ação:` + `Resposta final:` juntas | Roda a ação, **ignora** a resposta | A resposta é um chute anterior à observação |
| `Ação: calcular(2+2)` | Erro de formato, devolvido ao modelo | Fora do formato `ferramenta: entrada` |
| Só conversa, sem rótulos | Erro de formato, devolvido ao modelo | O modelo "esqueceu" o protocolo |

Erro de formato **não derruba o agente**: vira uma `Observação: Erro de formato...` e o modelo tenta de novo. É o mesmo princípio do `is_error` do tópico 6: o erro é informação para o modelo.

### A trava mais importante: `stop_sequences`

Sem ela, o modelo escreve a ação **e inventa a observação** na mesma resposta ("Observação: Curitiba tem 2 milhões..."), e segue raciocinando sobre um dado falso. O `stop_sequences: ["Observação:"]` faz a API cortar a geração ali. É exatamente o papel do `stop_reason: "tool_use"` na API nativa: parar e esperar o mundo real.

### A calculadora sem `eval()`

`eval(entrada_do_modelo)` roda qualquer JavaScript que o modelo escreva (ou que alguém faça ele escrever via prompt injection). A calculadora do código é um **parser descendente recursivo** de 40 linhas: aceita números, `+ - * / ^` e parênteses, e mais nada. `process.exit()` vira um erro de sintaxe, não um processo morto.

```
expr  = termo (('+' | '-') termo)*
termo = pot (('*' | '/') pot)*
pot   = unario ('^' pot)?          ← 2^3^2 = 2^9 = 512 (associativo à direita)
unario = '-' unario | número | '(' expr ')'
```

---

## 1.3 Texto vs nativo

| | ReAct em texto | Tool use nativo |
|---|---|---|
| Formato da ação | Regex sobre texto livre | JSON validado contra o schema (`strict: true`) |
| Parar antes do resultado | `stop_sequences` | `stop_reason: "tool_use"` |
| Várias ações de uma vez | Você proíbe (não tem como casar resultado com ação) | Chamadas paralelas, cada uma com `id` |
| Erros de formato | Acontecem; você trata | Praticamente zero com `strict` |
| Funciona com qualquer modelo | Sim, até modelos sem tool use | Só modelos com tool use |
| Tokens | Instruções do formato no prompt + raciocínio duplicado | Definições das ferramentas no prompt |

`npm run comparar` roda as 4 perguntas dos dois jeitos e conta acertos, passos, erros de formato e tokens. Use o ReAct em texto quando o modelo não tem tool use (alguns modelos locais pequenos) ou para entender o que acontece por baixo. Em produção, use o nativo.

---

## 1.4 Erros e rate limit: o que o SDK já faz

Em vez de confiar na documentação, `npm run retry` sobe um **servidor HTTP falso** no lugar da API e registra cada tentativa do SDK. Nada é cobrado. O que aparece:

```
1) 429 duas vezes com retry-after: 1, depois 200
    servidor: tentativa 1 em    17 ms | x-stainless-retry-count=0 → 429
    servidor: tentativa 2 em  1025 ms | x-stainless-retry-count=1 → 429
    servidor: tentativa 3 em  2028 ms | x-stainless-retry-count=2 → 200
2) 529 (sobrecarga) sem retry-after: o SDK espera com backoff exponencial + jitter
    servidor: tentativa 2 em   382 ms ...  tentativa 3 em  1181 ms
3) 400: erro do pedido, o SDK NÃO tenta de novo
4) 429 sempre: 4 tentativas (maxRetries=3), depois RateLimitError no seu código
5) 529 com 'x-should-retry: false': o SDK obedece o servidor e não tenta de novo
```

Lendo o código-fonte (`node_modules/@anthropic-ai/sdk/client.js`, funções `shouldRetry`, `retryRequest` e `calculateDefaultRetryTimeoutMillis`):

```
shouldRetry(response):
  x-should-retry: true/false  → obedece o servidor (vale mais que o status)
  408, 409, 429, ≥500         → tenta de novo
  resto (400, 401, 403, 404)  → não tenta: o pedido está errado

retryRequest():
  espera = retry-after-ms  ||  retry-after (segundos ou data HTTP)
  se não veio, ou ≤ 0, ou absurdo → backoff:
     min(0.5 s × 2^tentativa, 8 s) × (1 − até 25% de jitter)
```

O que isso ensina:

- **Não escreva um loop de retry por cima do SDK** para 429/5xx: ele já tenta 2 vezes por padrão (`maxRetries`). Um loop seu multiplica as tentativas (3 × 3 = 9) e piora o rate limit.
- **`retry-after: 0` é ignorado** e vira backoff (caso 4: as esperas foram 0,4 s, 1 s e 1,9 s). Descobrimos isso rodando, depois confirmamos no código.
- **O jitter** (até 25% a menos) evita que 100 clientes que tomaram 429 juntos voltem todos no mesmo milissegundo.
- **O `x-stainless-retry-count`** vai em todo pedido: o servidor sabe que é uma nova tentativa.
- **Erro que chega no seu código** já passou pelas tentativas. Trate do mais específico para o mais geral (`RateLimitError` → `BadRequestError` → `APIError`), porque cada um pede uma ação diferente: esperar, corrigir o pedido, ou desistir com mensagem clara.

Para um agente, o que falta no SDK é o **orçamento da tarefa**: o SDK tenta de novo uma chamada, mas não sabe que o agente já gastou 80% do tempo ou dos tokens. Esse freio é seu (tópico 6 do AI Engineer).

---

## Rodando o código

```sh
cd 01-react
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
```

```sh
npm run parser                      # sem API
npm run retry                       # sem API (servidor falso local)
npm run texto -- "Quantas vezes a área de Manaus é maior que a de Brasília?"
npm run nativo -- "Quantas vezes a área de Manaus é maior que a de Brasília?"
npm run comparar
```

```
passo 1: Preciso da área de Manaus e de Brasília. Começo por Manaus.
  → cidade(Manaus) = {"estado":"AM","populacao":2060000,"area_km2":11401}
passo 2: Agora Brasília.
  → cidade(Brasília) = {"estado":"DF","populacao":2820000,"area_km2":5760}
passo 3: Tenho as duas áreas; falta dividir.
  → calcular(11401/5760) = 1.9793
passo 4: ✓ resposta final

resposta: A área de Manaus é cerca de 1,98 vez a de Brasília.
```

```
  1 texto  ✓ | 3 passos | 0 erros de formato | 0 erros de ferramenta | 4210 tokens
  1 nativo ✓ | 3 passos | 0 erros de formato | 0 erros de ferramenta | 3380 tokens
  ...
texto  acertos 4/4 | 15 passos | 1 erros de formato | 19800 tokens
nativo acertos 4/4 | 11 passos | 0 erros de formato | 14100 tokens
```

Os números das execuções com API são ilustrativos. Os seus vão variar. As saídas de `parser` e `retry` são reais.

## Experimente

1. Tire o `stop_sequences` do `reactText` e rode a pergunta de Recife. O modelo inventa a observação? Que número ele inventa?
2. Rode `npm run nativo` com a pergunta de São Paulo. As 3 consultas de cidade vêm no mesmo passo (paralelas)? E no modo texto?
3. Mude o prompt do ReAct para aceitar `Ação: ferramenta(entrada)` e adapte a regex. Quantos casos do `npm run parser` quebram?
4. No `retryDemo`, troque `retry-after: "1"` por `retry-after-ms: "50"`. A espera muda? Confira na função `retryRequest`.
5. Crie um cliente com `maxRetries: 0` e envolva a chamada num loop seu de 3 tentativas. Rode o caso 4 e conte as tentativas no servidor: e com `maxRetries: 2` + seu loop?
6. Pergunte algo que a ferramenta não sabe ("densidade de Porto Alegre"). O agente admite que não sabe, ou inventa um número?

## Resumo

- **ReAct** = Pensamento → Ação → Observação em texto. O seu código lê o texto e roda a ferramenta.
- **O parser é o ponto fraco:** Markdown, várias ações, ação + resposta juntas, formato errado. Erro de formato vira observação, não crash.
- **`stop_sequences` impede o modelo de inventar a observação.** No nativo, isso é o `stop_reason: "tool_use"`.
- **Nunca `eval()` a saída do modelo.** Um parser pequeno aceita só o que você permite.
- **O SDK já tenta de novo** 408/409/429/5xx com backoff e jitter, e obedece `retry-after` e `x-should-retry`. Não empilhe outro retry por cima; cuide do orçamento da tarefa.
