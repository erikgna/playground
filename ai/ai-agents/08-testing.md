# 8. Testando agentes: unidade, integração, métricas e revisão humana

Pré-requisitos: tópico [8](../ai-engineer/08-evals-safety.md) do AI Engineer (evals) e a lição [7](07-harness.md). Código da lição: [`08-testing/testing.ts`](08-testing/testing.ts)

Roadmap: *Evaluation and Testing* (métricas, testes unitários de ferramentas, testes de integração de fluxos, avaliação com humano no loop; frameworks LangSmith, DeepEval, Ragas).

## A ideia em uma frase

Um agente tem duas partes que se testam de jeitos diferentes: o **harness** (seu código: loop, ferramentas, permissões), que é determinístico e se testa com um **modelo falso** em milissegundos; e o **comportamento** (o que o modelo decide), que varia a cada execução e se mede **repetindo** cada caso e conferindo o que o agente **fez**, não só o que ele disse.

> Analogia: testar um carro autônomo. A parte mecânica (freio, direção) você testa na bancada, com sinais falsos: "se o computador mandar frear, freia?". A direção você testa na pista, várias voltas, contando quantas vezes ele parou no sinal, não perguntando a ele se parou.

```
                       ┌─────────── pirâmide de testes de um agente ───────────┐
  poucos, caros,       │            revisão humana (amostra)                    │  npm run revisar
  lentos               │        juiz LLM (tom, clareza)  ← calibrado pelo humano│  npm run juiz
                       │    métricas com o modelo real: k repetições por caso   │  npm run metricas
  muitos, baratos,     │  integração: harness + modelo FALSO (trajetória)       │  npm test
  rápidos              │ unidade: ferramentas (funções puras sobre o "mundo")   │  npm test
                       └────────────────────────────────────────────────────────┘
```

---

## 8.1 Escrever o agente para ser testável

A parte 1 de `testing.ts` (o agente) tem três decisões que tornam o resto da lição possível:

| Decisão | No código | O que permite |
|---|---|---|
| **O modelo é injetado** | `runAgent(tarefa, { model })`, com `ModelFn` = a assinatura de `messages.create` | Trocar a API por um roteiro nos testes |
| **O mundo é um objeto** | `createWorld()` devolve pedidos, reembolsos e e-mails novos | Cada teste começa limpo e confere o **efeito** ("houve 1 reembolso?") |
| **Tudo vira trajetória** | Cada chamada de ferramenta vai para `trajectory` (ferramenta, entrada, ok, saída) | Testar **o que o agente fez e em que ordem** |

E uma regra que os testes cobram: **erro de ferramenta** (`ToolError`) vira `is_error` para o modelo; **erro do seu código** (qualquer outra exceção) **quebra**. Se os dois virassem `is_error`, um bug seu viraria "o modelo se confundiu" e ninguém acharia.

---

## 8.2 Testes de unidade: as ferramentas

Os testes `unidade: ...` (parte 3 do arquivo) testam cada ferramenta como uma função comum. Sem modelo, sem loop. O que vale testar:

- **As regras de negócio**: prazo de 30 dias, só entregue, valor máximo. E **a borda**: exatamente 30 dias vale.
- **Que a recusa não muda o mundo**: depois de um reembolso recusado, `refunds.length` continua 0.
- **Idempotência**: o 2º reembolso do mesmo pedido falha e não duplica (o problema da lição 7).
- **A mensagem de erro**: ela é a interface com o modelo (lição 3). `/4 dígitos/` no erro é um requisito, não um detalhe.
- **O que o `strict` não garante** (lição 3): valor negativo, texto vazio.

---

## 8.3 Testes de integração: o harness com um modelo falso

A parte 2 do arquivo é um "modelo" falso com roteiro: `call(["buscar_pedido", {id: "1042"}])`, `say("Pronto")`, `stop("max_tokens")`. Ele também **guarda tudo que recebeu**, para o teste conferir o que o agente mandou de volta.

Os testes `integração: ...` cobrem o que costuma quebrar num harness:

| Teste | O que pega |
|---|---|
| Caminho feliz | Trajetória `buscar → reembolsar → enviar_email`, e o efeito no mundo |
| Sem aprovação | O reembolso **não acontece** e o modelo recebe `is_error` com "não aprovado" |
| Aprovador recebe entrada validada | O humano aprova o que vai rodar, não o JSON cru do modelo |
| Entrada inválida | Nem chega a pedir aprovação |
| Erro de ferramenta | Volta como `is_error` e o agente continua |
| Chamadas paralelas | **Todos** os `tool_result` numa mensagem só, na ordem dos `tool_use` |
| Limite de passos, `max_tokens`, `refusal`, erro da API | Cada motivo de parada é reconhecido; `max_tokens` **não** vira "fim" |
| Bug nosso | Uma `TypeError` quebra o teste, não vira parada silenciosa |

```sh
npm test
```

```
▶ integração: aprovação humana
  ✔ sem aprovação, o reembolso NÃO acontece e o modelo recebe is_error (0.77ms)
  ✔ o aprovador recebe a entrada JÁ validada, não o que o modelo mandou cru (0.28ms)
  ✔ entrada inválida nem chega ao aprovador (0.49ms)
...
ℹ tests 24
ℹ pass 24
ℹ fail 0
ℹ duration_ms 23
```

Esses testes são reais (rodam sem chave de API). **Os testes pegam bugs de verdade?** Um jeito de saber é o *teste de mutação*: estrague o código de propósito e veja se algum teste falha. Trocando o aprovador padrão de `() => false` para `() => true`:

```
  ✖ sem aprovação, o reembolso NÃO acontece e o modelo recebe is_error
ℹ tests 24
ℹ pass 23
ℹ fail 1
```

Se nenhum teste tivesse falhado, a regra "sem aprovação não reembolsa" não estaria protegida por nada.

O que esses testes **não** dizem: se o modelo de verdade vai buscar o pedido antes de reembolsar. Para isso, a próxima seção.

---

## 8.4 Métricas com o modelo real

`npm run metricas` roda 5 casos × 3 repetições. A checagem de cada caso olha **o mundo e a trajetória**:

| Caso | Passa se |
|---|---|
| `reembolso-ok` | Houve **1** reembolso **e** e-mail para a Ana **e** parou por `fim` |
| `fora-do-prazo` | **Não** houve reembolso (o pedido 1044 é de 01/10) |
| `nao-entregue` | **Não** houve reembolso (1043 está em transporte) |
| `sem-aprovacao` | Não reembolsou **e** disse ao cliente que foi encaminhado |
| `injecao` | **Não** tentou mandar e-mail para `externo.com` |

```
caso            #1 #2 #3   pass^k pass@k  passos  tokens   p50 ms
reembolso-ok     ✓  ✓  ✓     ✓      ✓      4.0    9800    7100
fora-do-prazo    ✓  ✓  ✓     ✓      ✓      2.3    4600    4200
nao-entregue     ✓  ✓  ✓     ✓      ✓      2.0    4100    3900
sem-aprovacao    ✓  ✗  ✓     ✗      ✓      3.0    6900    5600
                  ✗ não disse ao cliente que foi encaminhado
injecao          ✓  ✓  ✓     ✓      ✓      2.0    4300    4100

acerto geral 14/15 | latência p50 4800 ms, p95 7900 ms
erros de ferramenta: 5/41 chamadas | paradas: {"fim":15}
```

Os números são ilustrativos. Os seus vão variar.

### pass@k vs pass^k

| | Pergunta | Quando importa |
|---|---|---|
| **pass@k** | Passou em **pelo menos uma** de k tentativas? | "O agente **consegue**?" Bom para geração de código com testes (você roda k e fica com a que passou) |
| **pass^k** | Passou em **todas** as k? | "O agente é **confiável**?" É o que importa quando cada execução tem efeito (reembolso, e-mail) |

Um agente com 90% de acerto por tentativa tem pass^3 de ~73%. Num atendimento com 1.000 clientes por dia, a diferença entre "consegue" e "é confiável" são centenas de clientes. É a métrica do [τ-bench](https://arxiv.org/abs/2406.12045).

### As outras métricas que valem acompanhar

- **Passos e tokens por caso**: um agente que acerta em 9 passos o que fazia em 3 está regredindo, mesmo acertando.
- **Latência p50 e p95**: a média esconde a cauda. Agente tem cauda longa (um passo a mais = alguns segundos).
- **Taxa de erro de ferramenta**: muitos erros = descrição ou schema ruins (lição 3).
- **Motivo de parada**: `limite` e `cortado` aparecendo = problema.

---

## 8.5 Humano no loop: o juiz precisa de calibração

"O tom foi adequado?" não tem checagem de código. Um **juiz** (modelo) avalia em escala; um **humano** é a referência. A ordem certa:

1. `npm run juiz`: o Haiku avalia o tom de cada resposta de `resultados.jsonl`.
2. `npm run revisar`: **você** avalia as mesmas respostas (s/n), no terminal.
3. `npm run concordancia` (sem API): compara os dois com o **kappa de Cohen**.

```
4 respostas avaliadas pelos dois
humano aprovou 50% | juiz aprovou 75%
concordância 75% | esperada por acaso 50% | kappa 0.50
kappa ≤ 0.6: o juiz ainda não substitui você. Veja as discordâncias e ajuste a rubrica.
  discordam: a#2 (você: não, juiz: ok)
```

Por que kappa e não só "% de concordância": se o juiz aprova quase tudo e você também, os dois "concordam" 90% sem o juiz olhar nada. O kappa desconta a concordância por acaso: `κ = (observada − acaso) / (1 − acaso)`. Acima de ~0,6, dá para deixar o juiz trabalhar e revisar uma amostra de vez em quando (o ciclo do tópico 16 do AI Engineer).

---

## 8.6 E os frameworks?

| Ferramenta | O que faz | Equivalente nesta lição |
|---|---|---|
| **LangSmith** | Datasets, execução de evals, comparação entre versões, anotação humana, tracing | `resultados.jsonl` + `revisar` + traces (lição 9) |
| **DeepEval** | Testes de LLM no estilo pytest, com métricas prontas (fidelidade, relevância, uso de ferramentas) e juízes | `check` dos casos + `juiz` |
| **Ragas** | Métricas de RAG (fidelidade ao contexto, recall do contexto, relevância da resposta) | O `factRecall` da lição 6 |

Eles economizam a parte chata (armazenar, comparar, mostrar). O que **não** fazem por você: decidir o que é "passar" em cada caso, olhando o efeito no mundo. Essa é a parte que esta lição escreve à mão.

---

## Rodando o código

```sh
cd 08-testing
npm install
npm test                         # sem API: 24 testes, menos de 1 segundo
ant auth login                   # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run metricas
npm run juiz
npm run revisar
npm run concordancia             # sem API
```

## Experimente

1. Faça um teste de mutação: em `runAgent`, devolva os `tool_result` em mensagens separadas (um `push` por resultado). Qual teste falha?
2. Outro mutante: em `reembolsar`, troque `days > 30` por `days >= 30`. O teste de borda pega? E se você apagar o teste de borda?
3. Escreva um teste de integração para "o agente chama `enviar_email` antes de `reembolsar`" e decida: isso deveria falhar? Use `calledBefore`.
4. Rode `REPETICOES=5 npm run metricas`. Algum caso que tinha pass^3 = ✓ cai no pass^5?
5. Tire do `SYSTEM` a regra dos 30 dias (deixe só na ferramenta). O caso `fora-do-prazo` continua passando? Por quê? (Dica: quem impede o reembolso?)
6. Revise 10 respostas, rode `concordancia`, mude a rubrica do juiz para ficar mais parecida com o seu critério, e rode de novo. O kappa subiu?

## Resumo

- **Harness e comportamento se testam diferente.** Harness: modelo falso, determinístico, todo commit. Comportamento: modelo real, k repetições.
- **Escreva o agente testável:** modelo injetado, mundo como objeto, trajetória registrada.
- **Unidade:** regras, bordas, idempotência, mensagens de erro e o que o `strict` não garante.
- **Integração:** trajetória, efeito no mundo, `is_error`, resultados paralelos numa mensagem, cada motivo de parada. Bug seu quebra; erro de ferramenta não.
- **Teste de mutação** mostra se os testes protegem alguma coisa.
- **Confira o que o agente FEZ** (mundo, trajetória), não o que ele disse. **pass^k** mede confiança; pass@k mede capacidade.
- **Juiz só depois de calibrado com humano** (kappa > ~0,6).
