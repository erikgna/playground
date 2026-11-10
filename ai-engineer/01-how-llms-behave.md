# 1. Como LLMs se comportam

Material de estudo do tópico 1 do [ai-engineer-roadmap.md](ai-engineer-roadmap.md). Exemplo mínimo, em um arquivo: [`01-llm-basics/llm.ts`](01-llm-basics/llm.ts). Versão completa: [`chat-cli`](chat-cli/).

Ao final, você deve conseguir:

- Explicar o que é um token e estimar o custo de uma conversa antes de rodá-la.
- Explicar por que a janela de contexto é um limite rígido e por que a qualidade cai antes de chegar nele.
- Explicar o que temperature e top-p fazem matematicamente e por que a mesma pergunta gera respostas diferentes.
- Ter um CLI de chat com streaming que mostra tokens, latência e custo de cada turno.

O modelo mental que amarra tudo: **um LLM é uma função que recebe uma sequência de tokens e devolve uma distribuição de probabilidade para o próximo token.** A geração é um loop: escolhe um token dessa distribuição, anexa à sequência, repete. Os três subtópicos são partes desse loop:

```
texto ──tokenizer──▶ [tokens] ──modelo──▶ probabilidades do próximo token ──sampling──▶ token
                        ▲                                                             │
                        └──────────────────── anexa e repete ─────────────────────────┘
          (cabe na janela de contexto?)                     (temperature / top-p)
```

---

## 1.1 Tokens

### O que são

O modelo não vê caracteres nem palavras, vê **tokens**: pedaços de texto mapeados para inteiros de um vocabulário fixo (tipicamente entre 100 mil e 250 mil entradas). O tokenizer é treinado antes do modelo, geralmente com BPE (*byte pair encoding*): começa com bytes e funde repetidamente os pares mais frequentes do corpus. O resultado:

- Palavras comuns em inglês costumam virar 1 token (`" the"`, `" function"`).
- Palavras raras, nomes próprios, código e outros idiomas se quebram em vários pedaços (`" paralelepípedo"` vira algo como `" paral" "elep" "íp" "edo"`).
- O espaço antes da palavra normalmente faz parte do token (`" casa"` e `"casa"` são tokens diferentes).
- Números são quebrados de formas pouco intuitivas, o que ajuda a explicar por que LLMs erram aritmética e contagem de letras: o modelo nunca "viu" os dígitos ou as letras isoladas.

Regra de bolso para inglês: ~4 caracteres ou ~0,75 palavra por token. Para português a razão é pior (mais tokens pelo mesmo conteúdo), porque o corpus de treino do tokenizer é majoritariamente inglês. **Não confie em regra de bolso para custo: meça.**

Cada provedor (e às vezes cada geração de modelo) tem seu próprio tokenizer. O mesmo texto dá contagens diferentes em modelos diferentes. Por exemplo, a família Claude mudou de tokenizer no Opus 4.7, e o mesmo texto passou a gerar até ~35% mais tokens. Por isso `tiktoken` (tokenizer da OpenAI) **não serve** para contar tokens do Claude: use o endpoint `count_tokens` do próprio provedor.

### Por que tokens determinam custo

Você paga por token, com preços separados para entrada e saída. Exemplo com o Claude Opus 5.5 (preços de nov/2026):

| | USD por 1M tokens |
|---|---|
| Entrada (input) | $4 |
| Saída (output) | $20 |

Três consequências que pegam todo mundo:

1. **Saída é 5× mais cara que entrada.** Respostas verbosas custam caro. Pedir respostas curtas é otimização de custo.
2. **Tokens de raciocínio contam como saída.** Modelos com *thinking* (raciocínio interno antes de responder) geram tokens que você não necessariamente vê, mas paga. Nos modelos Claude atuais isso é controlado pelo parâmetro `effort` (`low` … `max`).
3. **A API é stateless: o histórico inteiro é reenviado a cada turno.** O modelo não "lembra" da conversa; quem lembra é o seu código, que manda tudo de novo. O custo de entrada de uma conversa cresce aproximadamente com o quadrado do número de turnos.

Conta de exemplo: conversa de 20 turnos, cada turno (pergunta + resposta) somando ~500 tokens, respostas de ~250 tokens.

```
entrada total ≈ 500 × (1 + 2 + … + 20) = 500 × 210 = 105.000 tokens → 105.000 × $4/1M  = $0,42
saída total   ≈ 20 × 250              =   5.000 tokens →   5.000 × $20/1M = $0,10
```

A entrada domina, e domina por causa do reenvio. Esse é o motivo de existirem *prompt caching* (pagar menos pelo prefixo repetido) e compactação de histórico (tópico 5).

### Por que tokens determinam limites

- **`max_tokens`**: teto de tokens de saída por resposta. Se o modelo atinge esse teto, a resposta é cortada no meio e a API sinaliza `stop_reason: "max_tokens"`. Seu código precisa tratar esse caso.
- **Janela de contexto**: teto de entrada + saída (próxima seção).
- **Rate limits**: provedores limitam requisições por minuto *e* tokens por minuto (entrada e saída separadamente). Em produção você costuma bater no limite de tokens antes do de requisições.

### Exercícios

1. Pegue um parágrafo em português e a tradução em inglês. Conte os tokens dos dois com `client.messages.countTokens` e compare.
2. Conte tokens de um arquivo JSON formatado e do mesmo JSON minificado. Espaço em branco custa.
3. Conte os tokens de `"1234567"`, `"1.234.567"` e `"um milhão duzentos e trinta e quatro mil"`.

```ts
import Anthropic from "@anthropic-ai/sdk";
const client = new Anthropic();
const r = await client.messages.countTokens({
  model: "claude-opus-5-5",
  messages: [{ role: "user", content: "O rato roeu a roupa do rei de Roma." }],
});
console.log(r.input_tokens);
```

---

## 1.2 Janela de contexto

### O que é

A janela de contexto é o número máximo de tokens que o modelo processa de uma vez: **system prompt + histórico + mensagem atual + resposta gerada** (incluindo tokens de raciocínio). É um limite rígido da arquitetura: ultrapassou, a API recusa a requisição.

Tamanhos atuais: os modelos Claude 5.x têm 1M de tokens (o Haiku 4.5 tem 200K). Dá para consultar pela API (`client.models.retrieve(id)` → `max_input_tokens`), que é o que o CLI do final faz.

Ordem de grandeza útil: 1M de tokens equivale a alguns livros inteiros ou a um repositório de código médio. Parece infinito, mas não é, e o custo de usá-lo cheio é real ($4 por requisição só de entrada no Opus 5.5, e de novo a cada turno).

### Por que a qualidade cai em entradas longas

Caber na janela não significa ser bem usado. Três fenômenos documentados:

1. **Lost in the middle.** Modelos recuperam melhor informações do começo e do fim do contexto do que do meio (Liu et al., 2023, *"Lost in the Middle: How Language Models Use Long Contexts"*). Modelos mais novos melhoraram muito nisso, mas o efeito não sumiu.
2. **Context rot.** O desempenho cai de forma gradual à medida que o contexto cresce, mesmo em tarefas simples, e cai mais rápido quando há texto parecido com a resposta mas irrelevante (*distratores*). A Chroma publicou em 2025 um estudo com esse nome testando vários modelos.
3. **Atenção é um recurso finito.** No mecanismo de atenção, cada token "olha" para todos os anteriores e distribui peso entre eles. Mais tokens = mais coisas competindo pelo mesmo peso. Instruções importantes ficam diluídas no meio de 200 páginas de documentação.

Consequências práticas (que viram o tópico 5, Context Engineering):

- **Coloque só o que é relevante.** Mais contexto não é mais qualidade, a partir de certo ponto é menos.
- **Posição importa.** Para documentos longos, coloque o material no início e a pergunta/instrução no **final**.
- **Latência cresce com o contexto.** O tempo até o primeiro token (TTFT) aumenta com o tamanho da entrada, porque o modelo processa a entrada inteira antes de gerar qualquer coisa.
- **Conversas longas degradam.** Instruções dadas no turno 1 perdem força no turno 80.

### Exercício: needle in a haystack

Monte um texto longo (ex.: concatene vários arquivos `.md` deste repositório), esconda uma frase específica ("O código secreto é 7341") em posições diferentes (10%, 50%, 90%) e pergunte o código no final. Depois adicione distratores ("O código antigo era 7314", "O código de teste é 1347") e repita. Anote a contagem de tokens e o custo de cada tentativa.

---

## 1.3 Sampling: por que as saídas variam

### Do logit ao token

A cada passo, o modelo produz um número (*logit*) para cada token do vocabulário. A função softmax transforma logits em probabilidades:

```
p_i = exp(z_i / T) / Σ_j exp(z_j / T)
```

Daí o *sampler* escolhe um token. Estratégias:

- **Greedy**: sempre o mais provável. Determinístico em teoria, mas tende a repetição e texto sem graça.
- **Temperature (T)**: divide os logits antes do softmax.
  - `T < 1` aguça a distribuição (o favorito fica mais favorito). `T → 0` vira greedy.
  - `T > 1` achata a distribuição (tokens improváveis ganham chance). Mais "criativo", mais erro.
- **Top-k**: considera só os k tokens mais prováveis.
- **Top-p (nucleus sampling)**: ordena por probabilidade e mantém o menor conjunto cuja soma atinge p (ex.: 0,9), renormaliza e sorteia ali dentro. Corta a "cauda longa" de tokens absurdos sem fixar um número de candidatos.

Como cada token depende dos anteriores, uma escolha diferente no começo leva a respostas totalmente diferentes depois. Variação pequena por passo vira variação grande no texto.

### Veja na prática (sem API)

O simulador abaixo faz só o último passo, com logits inventados para o próximo token depois de *"O céu está ..."*. Rode com `npx tsx sampler.ts`.

```ts
const logits: Record<string, number> = {
  azul: 5.0, nublado: 3.8, limpo: 3.2, escuro: 2.5, lindo: 2.0, verde: -1.0, pizza: -4.0,
};

function softmax(entries: [string, number][], temperature: number): [string, number][] {
  const scaled = entries.map(([t, z]) => [t, z / temperature] as [string, number]);
  const max = Math.max(...scaled.map(([, z]) => z)); // estabilidade numérica
  const exps = scaled.map(([t, z]) => [t, Math.exp(z - max)] as [string, number]);
  const sum = exps.reduce((s, [, e]) => s + e, 0);
  return exps.map(([t, e]) => [t, e / sum]);
}

function topP(probs: [string, number][], p: number): [string, number][] {
  const sorted = [...probs].sort((a, b) => b[1] - a[1]);
  const kept: [string, number][] = [];
  let acc = 0;
  for (const item of sorted) {
    kept.push(item);
    acc += item[1];
    if (acc >= p) break;
  }
  const total = kept.reduce((s, [, q]) => s + q, 0);
  return kept.map(([t, q]) => [t, q / total]); // renormaliza
}

function sample(probs: [string, number][]): string {
  let r = Math.random();
  for (const [t, q] of probs) if ((r -= q) <= 0) return t;
  return probs[probs.length - 1][0];
}

function run(temperature: number, p = 1.0, n = 1000) {
  const probs = topP(softmax(Object.entries(logits), temperature), p);
  const counts: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const t = sample(probs);
    counts[t] = (counts[t] ?? 0) + 1;
  }
  const row = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([t, c]) => `${t} ${((c / n) * 100).toFixed(1)}%`)
    .join(" | ");
  console.log(`T=${temperature.toFixed(1)} top_p=${p.toFixed(2)} -> ${row}`);
}

for (const t of [0.1, 0.5, 1.0, 1.5, 3.0]) run(t);
console.log();
for (const p of [0.5, 0.9, 1.0]) run(1.0, p);
```

Saída real de uma execução:

```
T=0.1 top_p=1.00 -> azul 100.0%
T=0.5 top_p=1.00 -> azul 89.9% | nublado 7.5% | limpo 1.6% | escuro 0.9% | lindo 0.1%
T=1.0 top_p=1.00 -> azul 61.6% | nublado 17.7% | limpo 12.3% | escuro 4.7% | lindo 3.6% | verde 0.1%
T=1.5 top_p=1.00 -> azul 47.6% | nublado 21.1% | limpo 13.8% | escuro 10.0% | lindo 6.2% | verde 1.1% | pizza 0.2%
T=3.0 top_p=1.00 -> azul 30.8% | nublado 19.5% | limpo 17.2% | escuro 14.4% | lindo 12.6% | verde 4.0% | pizza 1.5%

T=1.0 top_p=0.50 -> azul 100.0%
T=1.0 top_p=0.90 -> azul 68.6% | nublado 19.3% | limpo 12.1%
T=1.0 top_p=1.00 -> azul 61.8% | nublado 20.4% | limpo 9.7% | escuro 4.4% | lindo 3.5% | verde 0.2%
```

Observe: com T=3 o "céu está pizza" aparece 1,5% das vezes. Com top-p 0,9 o absurdo nunca aparece, mesmo em T=1. Por isso top-p é a defesa contra a cauda longa.

Exercícios: mude os logits para uma distribuição quase empatada (`azul: 3.0, nublado: 2.9`) e veja que nem T baixo garante a mesma saída. Implemente top-k e compare com top-p.

### Por que a saída varia mesmo com temperature 0

Mesmo em greedy, rodar duas vezes pode dar resultados diferentes. A causa não é o sampler, é a conta: somas em ponto flutuante não são associativas (`(a+b)+c ≠ a+(b+c)` em float), e os kernels de GPU mudam a ordem das operações dependendo de quantas requisições estão no mesmo *batch* no servidor. Quando dois tokens estão quase empatados, essa diferença minúscula troca o vencedor, e a partir daí o texto diverge. (Ver *"Defeating Nondeterminism in LLM Inference"*, Thinking Machines Lab, 2025.)

### O que isso significa nos modelos atuais

Aqui a teoria encontra a prática de 2026: **nos modelos Claude atuais você não controla mais temperature, top-p nem top-k.** Os modelos da geração 4.7 em diante rejeitam valores diferentes do padrão, e a versão de API `2026-10-21` rejeita esses parâmetros em qualquer modelo (erro 400). Em modelos com raciocínio, o provedor ajusta o sampling internamente. Outros provedores e modelos locais (Ollama, tópico "Later") ainda expõem esses parâmetros, e vale testar lá para ver o efeito em texto real.

A conclusão de engenharia não muda, só fica mais forte: **trate a saída de um LLM como não determinística e projete para isso.**

- Quer formato confiável? Use structured output / JSON schema (tópico 2), não temperature 0.
- Quer saber se uma mudança de prompt piorou algo? Rode a mesma entrada várias vezes e meça taxa de acerto (evals, tópico 8), não compare uma execução com outra.
- Quer respostas mais curtas e diretas? Instrua no system prompt e ajuste `effort`.
- Precisa de idempotência? Guarde a resposta; não espere que a próxima chamada reproduza a anterior.

---

## 1.4 Build: CLI de chat com streaming

Objetivo: um chat no terminal, sem framework, usando o SDK oficial da Anthropic, que mostra em cada turno o que você acabou de estudar: tokens enviados, % da janela usada, tokens de saída, latência até o primeiro token e custo.

### Setup

```sh
mkdir chat-cli && cd chat-cli
npm init -y
npm i @anthropic-ai/sdk
npm i -D typescript tsx @types/node
export ANTHROPIC_API_KEY=sk-ant-...   # ou: ant auth login
npx tsx chat.ts
```

### `chat.ts`

```ts
import Anthropic from "@anthropic-ai/sdk";
import * as readline from "node:readline/promises";
import { stdin, stdout } from "node:process";

const MODEL = process.env.MODEL ?? "claude-opus-5-5";
// Preço em USD por 1 milhão de tokens (Claude Opus 5.5). Ajuste se trocar de modelo.
const PRICE = { input: 4, output: 20 };

const client = new Anthropic(); // lê ANTHROPIC_API_KEY do ambiente
const history: Anthropic.Beta.Messages.BetaMessageParam[] = [];

function cost(inputTokens: number, outputTokens: number): number {
  return (inputTokens * PRICE.input + outputTokens * PRICE.output) / 1_000_000;
}

async function main() {
  const model = await client.models.retrieve(MODEL);
  const window = model.max_input_tokens ?? 0;
  console.log(`modelo: ${model.id} | janela de contexto: ${window.toLocaleString()} tokens`);
  console.log("comandos: /limpar  /sair\n");

  const rl = readline.createInterface({ input: stdin, output: stdout });
  let totalCost = 0;

  while (true) {
    const line = (await rl.question("\nvocê> ")).trim();
    if (!line) continue;
    if (line === "/sair") break;
    if (line === "/limpar") {
      history.length = 0;
      console.log("(histórico apagado)");
      continue;
    }

    history.push({ role: "user", content: line });

    // Quanto do contexto vamos enviar? A API é stateless: o histórico inteiro vai de novo.
    const counted = await client.beta.messages.countTokens({ model: MODEL, messages: history });
    const pct = window ? ((counted.input_tokens / window) * 100).toFixed(3) : "?";
    console.log(`(enviando ${counted.input_tokens} tokens de contexto = ${pct}% da janela)`);

    const started = Date.now();
    let firstTokenAt = 0;

    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: "Você é um assistente conciso. Responda em português.",
      messages: history,
    });

    stdout.write("\nclaude> ");
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        if (!firstTokenAt) firstTokenAt = Date.now();
        stdout.write(event.delta.text);
      }
    }
    const msg = await stream.finalMessage();

    if (msg.stop_reason === "refusal") {
      history.pop(); // não deixa a pergunta recusada no histórico
      console.log("\n(o modelo recusou a mensagem)");
      continue;
    }
    if (msg.stop_reason === "max_tokens") {
      console.log("\n(resposta cortada: atingiu max_tokens)");
    }

    // Guarde o content inteiro (não só o texto): blocos de thinking precisam voltar intactos.
    history.push({ role: "assistant", content: msg.content });

    const { input_tokens, output_tokens } = msg.usage;
    const turnCost = cost(input_tokens, output_tokens);
    totalCost += turnCost;
    console.log(
      `\n\n[in ${input_tokens} | out ${output_tokens} | ` +
        `1º token ${firstTokenAt ? firstTokenAt - started : "-"}ms | total ${Date.now() - started}ms | ` +
        `$${turnCost.toFixed(5)} | sessão $${totalCost.toFixed(4)} | stop=${msg.stop_reason}]`,
    );
  }
  rl.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

Este código passou no type-check (`tsc --strict`) contra `@anthropic-ai/sdk@1.3.0`. Não foi executado contra a API.

### Pontos do código que valem entender

| Linha / trecho | Por quê |
|---|---|
| `history` no cliente | A API é stateless. A "memória" da conversa é esse array, reenviado inteiro a cada turno. |
| `countTokens` antes de enviar | Mostra o crescimento do contexto turno a turno. Na prática você usaria `usage.input_tokens` da resposta e evitaria a chamada extra; aqui ela existe para fins didáticos. |
| `stream` + `text_delta` | Streaming não deixa o modelo mais rápido; ele melhora a latência *percebida* (o usuário vê o primeiro token cedo) e evita timeouts HTTP em respostas longas. |
| `firstTokenAt` | Tempo até o primeiro token (TTFT). Compare com o total: a maior parte do tempo é geração de saída. |
| `effort: "low"` | Controla quanto o modelo raciocina antes de responder. Para chat simples, `low` reduz tokens de saída (= custo) e TTFT. |
| `stop_reason` | `end_turn` (terminou), `max_tokens` (cortado), `refusal` (recusou). Sempre verifique antes de confiar no conteúdo. |
| `fallbacks: "default"` | Se o classificador de segurança recusar a mensagem, a API tenta automaticamente em outro modelo, na mesma chamada. Por ser beta, usa `client.beta.messages`. Pode remover se preferir a API sem beta. |
| `content: msg.content` | Guarda os blocos completos da resposta (inclui blocos de thinking), não só o texto. Eles precisam voltar inalterados nos turnos seguintes. |

### Experimentos com o CLI

1. **Crescimento quadrático.** Converse 15 turnos e anote `in` de cada turno. Faça o gráfico mental: a entrada cresce a cada turno mesmo que suas perguntas sejam curtas.
2. **Custo de saída.** Peça "explique X em uma frase" e depois "explique X em detalhes". Compare `out` e custo.
3. **Effort.** Troque `effort` para `"high"` e faça uma pergunta de lógica. Compare `out`, TTFT e qualidade. Os tokens de raciocínio aparecem em `out` mesmo sem aparecer na tela.
4. **Truncamento.** Coloque `max_tokens: 50` e peça um texto longo. Veja o `stop=max_tokens`.
5. **Variação.** Faça a mesma pergunta aberta 3 vezes (use `/limpar` entre elas). As respostas diferem. Releia a seção 1.3.
6. **Contexto longo.** Cole um arquivo grande na conversa e observe o salto em `%` da janela, TTFT e custo.

---

## Checklist do tópico

- [ ] Sei explicar o que é um token e por que português custa mais que inglês.
- [ ] Sei estimar o custo de uma conversa de N turnos, considerando o reenvio do histórico.
- [ ] Sei por que tokens de saída e de raciocínio pesam mais no custo.
- [ ] Sei o que entra na janela de contexto e por que qualidade e latência pioram antes de ela encher.
- [ ] Sei explicar temperature e top-p com a fórmula do softmax.
- [ ] Sei por que a saída varia mesmo com temperature 0, e por que não posso depender de determinismo.
- [ ] O CLI de chat roda, faz streaming e mostra tokens, latência e custo por turno.

## Referências

- Anthropic, documentação da API: Messages, Streaming, Token counting, Models API (platform.claude.com/docs).
- Andrej Karpathy, *"Let's build the GPT Tokenizer"* (vídeo, 2024). Melhor explicação prática de BPE.
- Liu et al., *"Lost in the Middle: How Language Models Use Long Contexts"* (2023).
- Chroma, *"Context Rot: How Increasing Input Tokens Impacts LLM Performance"* (2025).
- Holtzman et al., *"The Curious Case of Neural Text Degeneration"* (2019). Artigo que introduziu nucleus sampling (top-p).
- Thinking Machines Lab, *"Defeating Nondeterminism in LLM Inference"* (2025).
