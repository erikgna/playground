// =============================================================================
// reasoning.ts — Tópico 13: Modelos de raciocínio e thinking
//
// Os modelos atuais pensam ANTES de responder (thinking). Esse pensamento é
// gerado como tokens de saída: você paga por ele e espera por ele. Este arquivo
// mede quando isso vale a pena.
//
//   npm run ver -- "problema"     # mostra o resumo do pensamento e quantos tokens ele custou
//   npm run esforco               # os mesmos problemas com effort low, medium e high: acerto × custo × tempo
//   npm run desligado             # Haiku com thinking desligado vs ligado
//   npm run ferramentas           # thinking intercalado com ferramentas, passo a passo
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";

const STRONG = "claude-opus-5-5";
const CHEAP = "claude-haiku-5-5";

// US$ por 1 milhão de tokens (nov/2026). Os tokens de thinking são cobrados como SAÍDA.
const PRICES: Record<string, { in: number; out: number }> = {
  [STRONG]: { in: 4, out: 20 },
  [CHEAP]: { in: 0.1, out: 0.5 },
};
const cost = (model: string, u: Anthropic.Usage) => (u.input_tokens * PRICES[model].in + u.output_tokens * PRICES[model].out) / 1_000_000;
const usd = (n: number) => `US$ ${n.toFixed(5)}`;
const text = (m: Anthropic.Message) => m.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
// Quantos dos tokens de saída foram pensamento (o resto é a resposta que você vê).
const thinkingTokens = (u: Anthropic.Usage) => u.output_tokens_details?.thinking_tokens ?? 0;

const client = new Anthropic();

// =============================================================================
// Os problemas: cada um tem UMA resposta numérica certa, para corrigir sem juiz
// =============================================================================
// Do fácil (thinking não ajuda) ao que tem pegadinha (thinking costuma ajudar).

const PROBLEMS: { name: string; question: string; answer: number }[] = [
  {
    name: "sentimento",
    question: "Classifique o sentimento do comentário: 'Adorei, chegou antes do prazo!'. Responda 1 para positivo ou 0 para negativo.",
    answer: 1,
  },
  { name: "conta", question: "Quanto é 17 × 23?", answer: 391 },
  {
    name: "dias úteis",
    question:
      "Um pagamento foi aprovado na sexta-feira, 20/11/2026. A entrega vence em 5 dias úteis, sem contar o dia da aprovação " +
      "e sem feriados. Em que dia de novembro a entrega vence?",
    answer: 27,
  },
  {
    name: "frete + pix",
    question:
      "Frete grátis acima de R$ 299 no Sul e Sudeste, e acima de R$ 399 nas demais regiões; senão, o frete custa R$ 25. " +
      "O Pix dá 5% de desconto nos produtos, aplicado ANTES de conferir o frete grátis. Um cliente de Recife compra " +
      "R$ 410 em produtos e paga no Pix. Quanto ele paga no total, em reais?",
    answer: 414.5,
  },
  {
    name: "caracol",
    question: "Um caracol está no fundo de um poço de 20 m. De dia sobe 3 m, à noite escorrega 2 m. Em que dia ele sai do poço?",
    answer: 18,
  },
  {
    name: "divisores",
    question: "Quantos números inteiros de 1 a 1000 não são divisíveis por 2, nem por 3, nem por 5?",
    answer: 266,
  },
];

const FORMAT = "\n\nNa última linha, escreva só: RESPOSTA: <número>";

// Lê o número depois de "RESPOSTA:" ("414,50", "R$ 414.50", "1.000" → números).
function parseAnswer(reply: string): number | null {
  const all = [...reply.matchAll(/RESPOSTA:\s*(?:R\$\s*)?(-?[\d.,]+)/gi)];
  if (!all.length) return null;
  const raw = all[all.length - 1][1].replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

type ThinkingOpts = { effort: "low" | "medium" | "high"; thinking?: Anthropic.ThinkingConfigParam };

// Resolve um problema com streaming, para medir DOIS tempos:
//   - até o primeiro texto da resposta (o que o usuário sente: enquanto pensa, a tela fica parada)
//   - até o fim
async function solve(model: string, p: (typeof PROBLEMS)[number], o: ThinkingOpts) {
  const t0 = performance.now();
  let firstText: number | null = null;
  const stream = client.messages.stream({
    model,
    max_tokens: 32000,
    output_config: { effort: o.effort },
    ...(o.thinking ? { thinking: o.thinking } : {}),
    messages: [{ role: "user", content: p.question + FORMAT }],
  });
  stream.on("text", () => {
    firstText ??= performance.now() - t0;
  });
  const msg = await stream.finalMessage();
  const got = parseAnswer(text(msg));
  return {
    ok: got !== null && Math.abs(got - p.answer) < 0.01,
    got,
    thinking: thinkingTokens(msg.usage),
    out: msg.usage.output_tokens,
    usd: cost(model, msg.usage),
    firstMs: Math.round(firstText ?? performance.now() - t0),
    totalMs: Math.round(performance.now() - t0),
  };
}

// Roda todos os problemas numa configuração e imprime uma linha por problema + o total.
async function runConfig(label: string, model: string, o: ThinkingOpts) {
  console.log(`\n── ${label} ──`);
  // Em paralelo: o tempo de CADA chamada continua sendo medido separadamente.
  const results = await Promise.all(PROBLEMS.map((p) => solve(model, p, o)));
  for (const [i, r] of results.entries()) {
    console.log(
      `  ${r.ok ? "✓" : "✗"} ${PROBLEMS[i].name.padEnd(12)} resposta ${String(r.got ?? "?").padStart(6)} | ` +
        `pensou ${String(r.thinking).padStart(5)} de ${String(r.out).padStart(5)} tokens | ` +
        `1º texto ${String(r.firstMs).padStart(6)} ms | fim ${String(r.totalMs).padStart(6)} ms | ${usd(r.usd)}`,
    );
  }
  const sum = (f: (r: (typeof results)[number]) => number) => results.reduce((s, r) => s + f(r), 0);
  const summary = {
    label,
    ok: results.filter((r) => r.ok).length,
    thinking: sum((r) => r.thinking),
    usd: sum((r) => r.usd),
    avgMs: Math.round(sum((r) => r.totalMs) / results.length),
  };
  console.log(`  total: ${summary.ok}/${PROBLEMS.length} certas | ${summary.thinking} tokens de thinking | ${usd(summary.usd)} | média ${summary.avgMs} ms`);
  return summary;
}

function printSummary(rows: Awaited<ReturnType<typeof runConfig>>[]) {
  console.log("\n── resumo ──");
  for (const r of rows)
    console.log(`  ${r.label.padEnd(30)} ${r.ok}/${PROBLEMS.length} certas | thinking ${String(r.thinking).padStart(6)} | ${usd(r.usd)} | média ${r.avgMs} ms`);
}

// =============================================================================
// DEMO 1 — Ver o pensamento
// =============================================================================
// Por padrão o texto do thinking vem VAZIO (display: "omitted"): o modelo pensa,
// você paga, mas não vê. Com display: "summarized" vem um RESUMO do pensamento.
// Nunca vem o pensamento bruto. E o display não muda o custo: só a visibilidade.

async function seeDemo(question: string) {
  const t0 = performance.now();
  let firstThinking: number | null = null;
  let firstText: number | null = null;
  process.stdout.write("\x1b[2m[pensando] ");
  const stream = client.messages.stream({
    model: STRONG,
    max_tokens: 32000,
    thinking: { type: "adaptive", display: "summarized" },
    output_config: { effort: "high" },
    messages: [{ role: "user", content: question }],
  });
  stream.on("thinking", (delta) => {
    firstThinking ??= performance.now() - t0;
    process.stdout.write(delta);
  });
  stream.on("text", (delta) => {
    if (firstText === null) {
      firstText = performance.now() - t0;
      process.stdout.write("\x1b[0m\n\n[resposta] ");
    }
    process.stdout.write(delta);
  });
  const msg = await stream.finalMessage();
  const u = msg.usage;
  const total = Math.round(performance.now() - t0);
  const shown = msg.content.reduce((s, b) => s + (b.type === "thinking" ? b.thinking.length : 0), 0);
  console.log(`\x1b[0m\n`);
  console.log(`tokens de saída: ${u.output_tokens} (${thinkingTokens(u)} de thinking, ${u.output_tokens - thinkingTokens(u)} de resposta)`);
  console.log(`o resumo mostrado tem ${shown} caracteres; você pagou pelos ${thinkingTokens(u)} tokens do pensamento completo`);
  console.log(`1º resumo do pensamento: ${Math.round(firstThinking ?? total)} ms | 1º texto da resposta: ${Math.round(firstText ?? total)} ms | fim: ${total} ms`);
  console.log(`custo: ${usd(cost(STRONG, u))}`);
}

// =============================================================================
// DEMO 2 — Effort: quanto pensar
// =============================================================================
// No Opus 5.5 o thinking está SEMPRE ligado (desligar dá erro 400). Quem controla
// a profundidade é o effort. O padrão nele é "medium". O budget_tokens antigo
// (um número fixo de tokens para pensar) não existe mais nos modelos atuais.

async function effortDemo() {
  const rows = [];
  for (const effort of ["low", "medium", "high"] as const) rows.push(await runConfig(`${STRONG} effort ${effort}`, STRONG, { effort }));
  printSummary(rows);
  console.log("\nOlhe por problema: onde o effort mais alto mudou o resultado, e onde só gastou mais?");
}

// =============================================================================
// DEMO 3 — Thinking desligado vs ligado
// =============================================================================
// No Haiku 5.5 dá para desligar o thinking (só com effort high ou menor).
// Mesmo modelo, mesmos problemas: a única diferença é pensar ou não.

async function offDemo() {
  const rows = [
    await runConfig(`${CHEAP} thinking desligado`, CHEAP, { effort: "medium", thinking: { type: "disabled" } }),
    await runConfig(`${CHEAP} thinking adaptive`, CHEAP, { effort: "medium", thinking: { type: "adaptive" } }),
  ];
  printSummary(rows);
  console.log("\nCom thinking desligado, o 1º texto chega quase na hora. Valeu o que se perdeu em acerto?");
}

// =============================================================================
// DEMO 4 — Thinking intercalado com ferramentas
// =============================================================================
// Num loop de ferramentas, o modelo pensa, chama uma ferramenta, recebe o
// resultado e pensa DE NOVO antes do próximo passo. Os blocos de thinking fazem
// parte do histórico: devolva msg.content INTEIRO, sem tirar nem mexer em nada.
// Editar ou remover um bloco de thinking antigo quebra a continuidade do raciocínio.

const TOOLS: Anthropic.Tool[] = [
  {
    name: "consultar_pedido",
    description: "Busca um pedido pelo número: itens com preço de tabela, total dos itens e quanto o cliente realmente pagou.",
    input_schema: { type: "object", properties: { numero: { type: "string" } }, required: ["numero"], additionalProperties: false },
    strict: true,
  },
  {
    name: "ler_politica",
    description: "Lê a política da loja sobre um assunto (ex.: 'devolucao_parcial').",
    input_schema: { type: "object", properties: { assunto: { type: "string" } }, required: ["assunto"], additionalProperties: false },
    strict: true,
  },
];

function runTool(name: string, input: Record<string, string>): string {
  if (name === "consultar_pedido" && input.numero === "1042")
    return JSON.stringify({
      itens: [
        { nome: "Fone Bluetooth", preco: 189.9 },
        { nome: "Capa", preco: 49.9 },
        { nome: "Cabo USB-C", preco: 29.9 },
      ],
      total_itens: 269.7,
      valor_pago: 237.22,
      observacao: "cupom de R$ 20 + 5% de desconto no Pix",
    });
  if (name === "consultar_pedido") return "pedido não encontrado";
  if (name === "ler_politica")
    return (
      "Devolução parcial: o cliente recebe a parte do valor PAGO que corresponde aos itens devolvidos. " +
      "Os descontos do pedido (cupom, Pix) são divididos entre os itens na proporção do preço de tabela. Arredonde para centavos."
    );
  return `ferramenta desconhecida: ${name}`;
}

async function toolsDemo() {
  const question = "Devolvi a capa e o cabo do pedido 1042. Quanto vou receber de volta?";
  console.log(`pergunta: ${question}\n(resposta certa: 237,22 × 79,80 / 269,70 = R$ 70,19)\n`);
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];
  let spent = 0;

  for (let step = 1; step <= 6; step++) {
    const msg = await client.messages.create({
      model: STRONG,
      max_tokens: 32000,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "medium" },
      tools: TOOLS,
      messages,
    });
    spent += cost(STRONG, msg.usage);
    console.log(`passo ${step} (${thinkingTokens(msg.usage)} tokens de thinking):`);
    for (const b of msg.content) {
      if (b.type === "thinking") console.log(`  \x1b[2m[thinking] ${b.thinking.replace(/\s+/g, " ").slice(0, 160)}…\x1b[0m`);
      else if (b.type === "tool_use") console.log(`  [tool_use] ${b.name}(${JSON.stringify(b.input)})`);
      else if (b.type === "text") console.log(`  [text] ${b.text}`);
      else console.log(`  [${b.type}]`);
    }
    // O histórico recebe a resposta INTEIRA, thinking incluído, exatamente como veio.
    messages.push({ role: "assistant", content: msg.content });
    if (msg.stop_reason !== "tool_use") break;
    const results: Anthropic.ToolResultBlockParam[] = msg.content
      .filter((b) => b.type === "tool_use")
      .map((b) => ({ type: "tool_result", tool_use_id: b.id, content: runTool(b.name, b.input as Record<string, string>) }));
    messages.push({ role: "user", content: results });
    console.log();
  }
  console.log(`\ncusto total: ${usd(spent)}`);
}

// =============================================================================
// Linha de comando
// =============================================================================

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "ver") await seeDemo(rest.join(" ") || PROBLEMS[4].question);
else if (cmd === "esforco") await effortDemo();
else if (cmd === "desligado") await offDemo();
else if (cmd === "ferramentas") await toolsDemo();
else console.log('uso: npm run ver -- "problema" | npm run esforco | npm run desligado | npm run ferramentas');
