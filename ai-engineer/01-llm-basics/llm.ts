// =============================================================================
// llm.ts — Tópico 1: Como um LLM funciona
//
// Três demonstrações:
//
//   npm run sampling                       # como o modelo sorteia a próxima palavra (sem API)
//   npm run tokens -- "algum texto"        # quantos tokens um texto gasta
//   npm run chat -- "explique recursão"    # resposta ao vivo, com tempo e custo
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-5-5";
const CONTEXT_WINDOW = 1_000_000; // máximo de tokens que o modelo lê de uma vez
const PRICE_IN = 4 / 1_000_000; // US$ por token enviado
const PRICE_OUT = 20 / 1_000_000; // US$ por token recebido (5x mais caro)

// --- 1. Sorteio da próxima palavra (sem API) ---------------------------------
// O modelo dá uma nota para cada palavra possível. As notas viram chances
// (porcentagens) e uma palavra é sorteada.
// A "temperature" muda o sorteio:
//   baixa → a favorita quase sempre ganha (previsível)
//   alta  → palavras improváveis ganham chance (criativo, mas erra mais)
function sampling() {
  const logits: Record<string, number> = { azul: 3.0, cinza: 1.5, lindo: 1.2, enorme: 0.3, verde: -1.0 };

  for (const T of [0.2, 1.0, 2.0]) {
    // Notas → porcentagens (fórmula "softmax")
    const exp = Object.entries(logits).map(([tok, l]) => [tok, Math.exp(l / T)] as const);
    const sum = exp.reduce((s, [, e]) => s + e, 0);
    const probs = exp.map(([tok, e]) => [tok, e / sum] as const);

    // Sorteia 10 vezes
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

// --- 2. Tokens ---------------------------------------------------------------
// O modelo lê pedaços de palavra (tokens). Eles definem o preço e o limite.
// Contar tokens é grátis.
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

// --- 3. Chat com resposta ao vivo (streaming) --------------------------------
// Em vez de esperar a resposta inteira, mostramos cada pedaço assim que chega.
// O tempo até o 1º pedaço é o que dá a sensação de "rápido" ou "lento".
async function chat(question: string) {
  const client = new Anthropic();
  const start = Date.now();
  let ttft = 0; // tempo até o primeiro pedaço

  const stream = client.messages.stream({
    model: MODEL,
    max_tokens: 16000, // limite de tamanho da resposta
    output_config: { effort: "low" }, // pensar pouco: mais rápido e barato
    messages: [{ role: "user", content: question }],
  });
  stream.on("text", (delta) => {
    if (!ttft) ttft = Date.now() - start;
    process.stdout.write(delta);
  });
  const msg = await stream.finalMessage();

  // Custo = tokens enviados + tokens recebidos (o "pensamento" conta como recebido)
  const { input_tokens: inT, output_tokens: outT } = msg.usage;
  const cost = inT * PRICE_IN + outT * PRICE_OUT;
  console.log(`\n\n[in ${inT} | out ${outT} | 1º token ${ttft}ms | total ${Date.now() - start}ms | US$ ${cost.toFixed(5)} | stop=${msg.stop_reason}]`);
}

// --- Linha de comando ---------------------------------------------------------
const [cmd, ...rest] = process.argv.slice(2);
const text = rest.join(" ");
if (cmd === "sampling") sampling();
else if (cmd === "tokens" && text) await tokens(text);
else if (cmd === "chat" && text) await chat(text);
else console.log('uso: npm run sampling | npm run tokens -- "texto" | npm run chat -- "pergunta"');
