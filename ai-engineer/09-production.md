# 9. Produção: custo, latência e confiabilidade

Pré-requisitos: tópicos [1](01-how-llms-behave.md) a [8](08-evals-safety.md), principalmente o [1](01-how-llms-behave.md) (tokens e preço) e o [8](08-evals-safety.md) (tracing e evals). Código do tópico: [`09-prod/prod.ts`](09-prod/prod.ts)

## A ideia em uma frase

Em produção, o app roda milhares de vezes por dia. Aí aparecem três perguntas que não apareciam no protótipo: **quanto custa** cada resposta, **quanto o usuário espera** por ela e **o que acontece quando a API falha**. Este tópico mostra as alavancas para cada uma: cache de prompt, escolher o modelo pela tarefa, orçamento, retry com modelo reserva e processamento em lote.

> Analogia: um restaurante. O cache é deixar o molho pronto em vez de fazer do zero a cada prato. Escolher o modelo é não chamar o chef para fritar batata. O retry é ter um segundo fornecedor quando o primeiro não entrega. O batch é cozinhar as marmitas da semana de uma vez, mais barato.

```
 pergunta
    │
    ▼
 orçamento ok? ──não──▶ avisa o usuário / modelo mais barato
    │ sim
    ▼
 classificador barato ──simples──▶ modelo barato ─┐
    │ complexa                                    │
    ▼                                             ▼
 modelo forte ──falhou (429/529/timeout)──▶ retry com espera ──▶ modelo reserva
    │                                             │
    └──────────── prefixo em cache ───────────────┘
```

---

## 9.1 Para onde vai o dinheiro (e o tempo)

Você paga por token, e entrada e saída têm preços diferentes:

| Modelo | Entrada (US$/1M) | Saída (US$/1M) | Leitura do cache (US$/1M) |
|---|---|---|---|
| Claude Opus 5.5 | 4,00 | 20,00 | 0,20 |
| Claude Haiku 5.5 | 0,10 | 0,50 | 0,01 |

Preços de nov/2026 (no Haiku, para prompts de até 100 mil tokens). Confira a [página de preços](https://platform.claude.com/docs/en/about-claude/pricing).

Duas consequências:

- **Saída custa 5x a entrada.** Pedir "responda em até 4 frases" economiza mais que cortar o prompt pela metade.
- **Num app com contexto fixo grande** (manual, documentação, ferramentas, histórico), a maior parte dos tokens de entrada é **igual em toda chamada**. É aí que entra o cache.

O tempo segue a mesma lógica: ler tokens de entrada é rápido, gerar tokens de saída é lento (um por vez). Resposta longa = espera longa. O streaming do tópico 1 não reduz o tempo total, mas faz o usuário ver algo logo.

Comece medindo. O tracing do tópico 8 já anota tokens e tempo de cada chamada. Sem esses números, otimização é chute.

---

## 9.2 Prompt caching: não pagar duas vezes pelo mesmo começo

A API pode guardar o **começo do prompt** (o prefixo). Se a próxima requisição começar **exatamente igual, byte por byte**, essa parte é lida do cache:

- **Mais barata:** a leitura do cache custa uma fração da entrada normal.
- **Mais rápida:** o modelo não precisa reprocessar aquele trecho.
- **Gravar custa um pouco mais** na primeira vez: 1,25x a entrada no cache de 5 minutos, 2x no de 1 hora. Com 5 minutos, duas chamadas com o mesmo prefixo já se pagam.

```
 chamada 1:  [ tools | system (manual de 2.000 tokens) ] [ pergunta 1 ]   → GRAVA o prefixo
 chamada 2:  [ tools | system (manual de 2.000 tokens) ] [ pergunta 2 ]   → LÊ o prefixo
              └──────────── igual: vem do cache ───────┘  └─ muda ─┘
```

Regras que importam:

| Regra | Por quê |
|---|---|
| **O que não muda vem primeiro**, o que muda vem por último | A ordem é `tools` → `system` → `messages`. Qualquer diferença no meio invalida tudo depois dela |
| **Marque onde o prefixo termina** com `cache_control` | Sem o marcador, nada é guardado |
| **O cache dura ~5 minutos** sem uso (renova a cada leitura). Há opção de 1 hora | App com pouco tráfego quase nunca acerta o cache de 5 minutos |
| **Prefixo muito curto não é guardado** (mínimo de ~512 tokens nos modelos novos) | Sem erro: só `cache_creation_input_tokens: 0` |
| **Confira `cache_read_input_tokens`** na resposta | Se for sempre 0, algo está quebrando o prefixo |

O erro mais comum é invisível: um **timestamp, id de requisição ou nome do usuário no começo do system prompt**. Cada chamada fica com um prefixo diferente e o cache nunca acerta. O código mostra isso com `--quebrado`.

---

## 9.3 Escolher o modelo pela tarefa

Nem toda pergunta precisa do modelo mais caro. "Qual o prazo de devolução?" é um fato do manual. "Comprei há 10 dias, veio com defeito e o cupom não foi aplicado" combina várias regras.

O padrão: **um modelo barato classifica**, e a classificação decide quem responde.

| Tarefa | Modelo |
|---|---|
| Classificar, extrair campos, resumir texto curto, responder fato direto | Barato (Haiku) |
| Raciocinar com várias regras, código, agentes, casos com exceções | Forte (Opus) |

Cuidados:

- **O classificador também erra.** Na dúvida, mande para o modelo forte: errar para o lado caro custa dinheiro, errar para o lado barato custa uma resposta errada.
- **Antes de montar uma cascata de modelos, teste o modelo forte com `effort` baixo.** Muitas vezes fica tão barato quanto e você mantém um modelo só. E o cache é por modelo: numa cascata, cada modelo tem o seu, e um não aproveita o do outro.
- **Meça com os evals do tópico 8.** "Ficou mais barato" só vale se "continua certo" também for verdade.
- **Compare o custo por tarefa resolvida, não por chamada.** Uma chamada barata que precisa de 3 tentativas não é barata.

---

## 9.4 Orçamento: um limite antes da conta chegar

Um usuário (ou um bug, ou um ataque) pode fazer o app gastar sem parar. Coloque limites **no código**:

| Limite | Exemplo no código |
|---|---|
| Por resposta | `max_tokens` |
| Por tarefa de agente | Os freios do tópico 6 (passos, tokens totais) |
| Por usuário, por dia | `gastos.json` com limite de US$ 0,05 |

Para saber o custo **antes** de chamar, conte os tokens de entrada com `countTokens`. A saída ainda não dá para saber, então o código confere o orçamento com a estimativa de entrada e soma o custo real depois da resposta.

O que fazer quando estoura é decisão de produto: bloquear, avisar, ou cair para um modelo mais barato.

---

## 9.5 Quando a API falha: retry com espera e modelo reserva

A API às vezes responde com erro. Alguns erros **passam sozinhos**, outros não:

| Erro | Passa sozinho? | O que fazer |
|---|---|---|
| 429 (muitas requisições) | Sim | Esperar o tempo do cabeçalho `retry-after` e tentar de novo |
| 529 (API sobrecarregada), 500 | Sim | Tentar de novo com espera crescente |
| Timeout, conexão caiu | Sim | Tentar de novo |
| 400 (requisição errada), 401 (chave), 404 | **Não** | Corrigir o código. Tentar de novo dá o mesmo erro |

**Espera crescente com sorteio** (exponential backoff + jitter): 0,5s, 1s, 2s, cada uma com um pouco de aleatório. O aleatório importa: sem ele, mil clientes que falharam juntos tentam de novo juntos e derrubam a API de novo.

**O SDK já faz isso sozinho** (`maxRetries: 2` por padrão). O código desliga para mostrar a lógica por dentro. Em produção, deixe o SDK fazer e ajuste só `maxRetries` e `timeout`.

Quando as tentativas acabam, o próximo passo é o **modelo reserva**: outro modelo (ou outro provedor) para a mesma pergunta. A resposta pode ser um pouco pior, mas é melhor que uma tela de erro.

Um cuidado: o retry repete a chamada. Se a chamada **executa uma ação** (enviar e-mail, cobrar), repetir pode executar duas vezes. Veja idempotência no tópico 11.

---

## 9.6 Batch API: metade do preço para o que pode esperar

Muita coisa não tem ninguém esperando na tela: rodar os evals, classificar os tickets do dia, gerar resumos de madrugada. Para isso existe a **Batch API**:

- Você envia até 100 mil requisições de uma vez e recebe um id.
- Busca o resultado depois: costuma levar minutos, no máximo 24 horas.
- **Custa 50%** do preço normal. O cache também funciona dentro do batch.
- Os resultados chegam **em qualquer ordem**: identifique cada um pelo `custom_id`.

Regra simples: se ninguém está esperando a resposta, use batch.

---

## Rodando o código

```sh
cd 09-prod
npm install
export ANTHROPIC_API_KEY=sk-ant-...
```

**Cache:**

```sh
npm run cache
```

```
sem cache:
  in  2210 | grava cache     0 | lê cache     0 | out   80 |  3100 ms | US$ 0.01044
  in  2215 | grava cache     0 | lê cache     0 | out   95 |  3300 ms | US$ 0.01076
  in  2212 | grava cache     0 | lê cache     0 | out   90 |  3200 ms | US$ 0.01065

com cache:
  in    20 | grava cache  2190 | lê cache     0 | out   85 |  3200 ms | US$ 0.01273
  in    25 | grava cache     0 | lê cache  2190 | out   92 |  2500 ms | US$ 0.00238
  in    22 | grava cache     0 | lê cache  2190 | out   88 |  2400 ms | US$ 0.00229

sem cache                      total US$ 0.03185 | 9600 ms
com cache                      total US$ 0.01740 | 8100 ms
```

Rode `npm run cache -- --quebrado` e veja `lê cache` ficar sempre em 0.

**Escolher o modelo + orçamento:**

```sh
npm run route -- "qual o valor do frete expresso?"
npm run route -- "comprei há 12 dias, veio com defeito, paguei no Pix com cupom. Quanto recebo de volta e quando?"
USUARIO=bruno npm run route -- "..."     # outro usuário, outro orçamento
```

```
classificação (claude-haiku-5-5): simples: valor fixo que está no manual  [US$ 0.00004]
orçamento de ana hoje: gastou US$ 0.00000 de US$ 0.05000 | esta pergunta: ~US$ 0.00022 de entrada

respondido por claude-haiku-5-5:
A entrega expressa custa R$ 39,90 fixo e só existe para capitais do Sudeste (1 a 2 dias úteis).

custo: classificar US$ 0.00004 + responder US$ 0.00026 = US$ 0.00030
(os mesmos tokens no claude-opus-5-5 custariam US$ 0.01040)
```

**Falha e modelo reserva:**

```sh
npm run falha
```

```
  claude-opus-5-5: tentativa 1 falhou (APIConnectionTimeoutError). Nova tentativa em 612 ms
  claude-opus-5-5: tentativa 2 falhou (APIConnectionTimeoutError). Nova tentativa em 1103 ms
✗ claude-opus-5-5 desistiu (Request timed out.). Indo para o próximo modelo.

✓ respondido por claude-haiku-5-5:
...
```

**Batch:**

```sh
npm run batch                      # envia e acompanha
npm run batch -- msgbatch_01...    # volta a acompanhar um batch já enviado
```

Os números acima são ilustrativos. Os seus vão variar.

## Experimente

1. Rode `npm run cache` duas vezes seguidas. Na segunda, a 1ª pergunta "com cache" já lê do cache? Por quê?
2. Rode `npm run cache -- --quebrado`. Agora mova o timestamp para **depois** do manual (no fim do texto do system). O cache volta a funcionar?
3. Faça 5 perguntas pelo `route`. O classificador acertou todas? Alguma "simples" deveria ter ido para o Opus?
4. Diminua `DAILY_LIMIT_USD` até o orçamento estourar. O que seria melhor para o usuário: bloquear ou responder com o Haiku?
5. Em `fallbackDemo`, troque o `timeout: 1` por um nome de modelo que não existe. O retry tenta de novo? Deveria?
6. Rode os evals do tópico 8 pela Batch API. Quanto custaria a suíte?

## Resumo

- **Meça antes de otimizar:** tokens e tempo de cada chamada (tracing do tópico 8).
- **Cache:** o que não muda primeiro, o que muda por último. Confira `cache_read_input_tokens`. Timestamp no início do prompt mata o cache.
- **Modelo pela tarefa:** barato classifica e responde o simples, forte raciocina. Na dúvida, o forte. Confirme com evals.
- **Orçamento no código:** por resposta, por tarefa e por usuário.
- **Retry só para erros que passam sozinhos** (429, 5xx, rede), com espera crescente e sorteio. Depois, modelo reserva.
- **Batch:** se ninguém está esperando, metade do preço.
