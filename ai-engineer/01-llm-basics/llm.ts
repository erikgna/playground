// =============================================================================
// llm.ts — Tópico 1: How LLMs Behave
//
// Três demonstrações, uma por conceito do tópico:
//
//   npm run sampling                       # sem API: por que a saída varia
//   npm run tokens -- "algum texto"        # quanto um texto custa em tokens
//   npm run chat -- "explique recursão"    # streaming, uso e custo de uma chamada
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-5-5";
const CONTEXT_WINDOW = 1_000_000; // tokens
const PRICE_IN = 4 / 1_000_000; // US$ por token de entrada (Opus 5.5, nov/2026)
const PRICE_OUT = 20 / 1_000_000; // US$ por token de saída

// --- 1. Sampling (sem API) --------------------------------------------------
// O modelo não escolhe uma palavra: ele dá uma nota (logit) para cada token
// possível. O sampler transforma as notas em probabilidades (softmax) e sorteia.
// Temperature divide os logits antes do softmax:
//   T baixo  → o mais provável domina (quase determinístico)
//   T alto   → distribuição achatada (mais variado, mais erro)
// Nos modelos atuais da API, temperature não é configurável (400). O sorteio
// continua acontecendo; por isso a mesma pergunta dá respostas diferentes.
function sampling() {
  const logits: Record<string, number> = { azul: 3.0, cinza: 1.5, lindo: 1.2, enorme: 0.3, verde: -1.0 };

  for (const T of [0.2, 1.0, 2.0]) {
    const exp = Object.entries(logits).map(([tok, l]) => [tok, Math.exp(l / T)] as const);
    const sum = exp.reduce((s, [, e]) => s + e, 0);
    const probs = exp.map(([tok, e]) => [tok, e / sum] as const);

    const draws = Array.from({ length: 10 }, () => {
      let r = Math.random();
      for (const [tok, p] of probs) if ((r -= p) <= 0) return tok;
      return probs[probs.length - 1][0];
    });

    console.log(`\nT=${T}  "O céu é ___"`);
    for (const [tok, p] of probs) console.log(`  ${tok.padEnd(7)} ${(p * 100).toFixed(1).padStart(5)}%  ${"█".repeat(Math.round(p * 40))}`);
    console.log(`  10 sorteios: ${draws.join(", ")}`);
  }
}

// --- 2. Tokens --------------------------------------------------------------
// O modelo lê tokens (pedaços de palavra), não caracteres. Tokens definem o
// preço e o limite da janela de contexto. countTokens é gratuito.
async function tokens(text: string) {
  const client = new Anthropic();
  const { input_tokens } = await client.messages.countTokens({
    model: MODEL,
    messages: [{ role: "user", content: text }],
  });
  console.log(`${text.length} caracteres → ${input_tokens} tokens (${(text.length / input_tokens).toFixed(2)} chars/token)`);
  console.log(`${((input_tokens / CONTEXT_WINDOW) * 100).toFixed(4)}% da janela de ${CONTEXT_WINDOW.toLocaleString()} tokens`);
  console.log(`enviar isso 1 milhão de vezes: US$ ${(input_tokens * PRICE_IN * 1_000_000).toFixed(0)}`);
  console.log("(a contagem inclui alguns tokens fixos do formato da mensagem)");
}

// --- 3. Chat com streaming ---------------------------------------------------
// Sem streaming, você espera a resposta inteira. Com streaming, os tokens
// aparecem conforme são gerados. O tempo até o 1º token (TTFT) é o que o
// usuário sente como "lentidão".
async function chat(question: string) {
  const client = new Anthropic();
  const start = Date.now();
  let ttft = 0;

  const stream = client.messages.stream({
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: "low" }, // pouco raciocínio: resposta mais rápida e barata
    messages: [{ role: "user", content: question }],
  });
  stream.on("text", (delta) => {
    if (!ttft) ttft = Date.now() - start;
    process.stdout.write(delta);
  });
  const msg = await stream.finalMessage();

  const { input_tokens: inT, output_tokens: outT } = msg.usage;
  const cost = inT * PRICE_IN + outT * PRICE_OUT;
  // Saída custa 5x a entrada. Os tokens de raciocínio (thinking) contam como saída.
  console.log(`\n\n[in ${inT} | out ${outT} | 1º token ${ttft}ms | total ${Date.now() - start}ms | US$ ${cost.toFixed(5)} | stop=${msg.stop_reason}]`);
}

// --- CLI --------------------------------------------------------------------
const [cmd, ...rest] = process.argv.slice(2);
const text = rest.join(" ");
if (cmd === "sampling") sampling();
else if (cmd === "tokens" && text) await tokens(text);
else if (cmd === "chat" && text) await chat(text);
else console.log('uso: npm run sampling | npm run tokens -- "texto" | npm run chat -- "pergunta"');
