// =============================================================================
// react.ts — Lição 1: ReAct escrito à mão, sem "tool use" nativo
//
// O ReAct (Yao et al., 2022) é o avô dos agentes: o modelo escreve em TEXTO
//   Pensamento: ...      ← raciocina
//   Ação: ferramenta: x  ← pede uma ação
// e o SEU código lê esse texto, roda a ferramenta e devolve
//   Observação: ...      ← o que aconteceu
// até o modelo escrever "Resposta final:". Antes do tool use nativo (2023),
// todo agente era assim. Escrever um à mão mostra o que a API nativa resolve.
//
//   npm run texto -- "pergunta"     # ReAct em texto, com parser feito à mão
//   npm run nativo -- "pergunta"    # o mesmo agente com tool use nativo
//   npm run comparar                # os dois nas mesmas 4 perguntas: acerto, passos, erros de formato
//   npm run parser                  # (sem API) o parser contra 8 saídas "estranhas" do modelo
//   npm run retry                   # (sem API) um servidor falso responde 429/529/400: o que o SDK faz?
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

const MODEL = "claude-opus-5-5";
const MAX_STEPS = 8;
const client = new Anthropic();

// =============================================================================
// 1. Ferramentas (dados fictícios e arredondados, só para o exemplo)
// =============================================================================

const CITIES: Record<string, { estado: string; populacao: number; area_km2: number }> = {
  "são paulo": { estado: "SP", populacao: 11_450_000, area_km2: 1521 },
  "rio de janeiro": { estado: "RJ", populacao: 6_210_000, area_km2: 1200 },
  "belo horizonte": { estado: "MG", populacao: 2_320_000, area_km2: 331 },
  curitiba: { estado: "PR", populacao: 1_770_000, area_km2: 435 },
  recife: { estado: "PE", populacao: 1_490_000, area_km2: 218 },
  manaus: { estado: "AM", populacao: 2_060_000, area_km2: 11_401 },
  brasília: { estado: "DF", populacao: 2_820_000, area_km2: 5760 },
};

function cidade(nome: string): string {
  const key = nome.trim().toLowerCase().replace(/^["']|["']$/g, "");
  const c = CITIES[key];
  if (!c) throw new Error(`cidade "${nome}" não encontrada. Conhecidas: ${Object.keys(CITIES).join(", ")}`);
  return JSON.stringify(c);
}

// Uma calculadora SEM eval(). O modelo manda texto; eval() rodaria qualquer
// código que ele escrevesse (ou que alguém fizesse ele escrever).
// Parser descendente recursivo: expr = termo (('+'|'-') termo)*
//                                termo = pot (('*'|'/') pot)*
//                                pot   = unario ('^' pot)?        ← associativo à direita
//                                unario = '-' unario | numero | '(' expr ')'
function calcular(src: string): string {
  const s = src.replace(/\s+/g, "").replace(/_/g, "");
  let i = 0;
  const peek = () => s[i];
  const fail = (msg: string): never => {
    throw new Error(`${msg} na posição ${i} de "${src}". Use só números, + - * / ^ e parênteses.`);
  };
  const expr = (): number => {
    let v = term();
    while (peek() === "+" || peek() === "-") v = s[i++] === "+" ? v + term() : v - term();
    return v;
  };
  const term = (): number => {
    let v = pow();
    while (peek() === "*" || peek() === "/") {
      const op = s[i++];
      const r = pow();
      if (op === "/" && r === 0) fail("divisão por zero");
      v = op === "*" ? v * r : v / r;
    }
    return v;
  };
  const pow = (): number => {
    const base = unary();
    if (peek() === "^") {
      i++;
      return base ** pow();
    }
    return base;
  };
  const unary = (): number => {
    if (peek() === "-") {
      i++;
      return -unary();
    }
    if (peek() === "(") {
      i++;
      const v = expr();
      if (peek() !== ")") fail("faltou fechar o parêntese");
      i++;
      return v;
    }
    const m = /^\d+(\.\d+)?/.exec(s.slice(i));
    if (!m) fail(`esperava um número, achei "${peek() ?? "fim"}"`);
    i += m![0].length;
    return Number(m![0]);
  };
  if (!s) fail("expressão vazia");
  const v = expr();
  if (i < s.length) fail(`sobrou "${s.slice(i)}"`);
  return String(Math.round(v * 10_000) / 10_000);
}

const TOOLS: Record<string, { desc: string; run: (input: string) => string }> = {
  cidade: { desc: "dados de uma cidade brasileira (estado, população, área em km²). Entrada: o nome da cidade.", run: cidade },
  calcular: { desc: "faz uma conta. Entrada: uma expressão com números, + - * / ^ e parênteses, ex.: (2+3)*4.", run: calcular },
};

function runTool(name: string, input: string): { ok: boolean; out: string } {
  const tool = TOOLS[name];
  if (!tool) return { ok: false, out: `ferramenta "${name}" não existe. Existem: ${Object.keys(TOOLS).join(", ")}` };
  try {
    return { ok: true, out: tool.run(input) };
  } catch (e) {
    return { ok: false, out: `erro: ${e instanceof Error ? e.message : String(e)}` };
  }
}

// =============================================================================
// 2. O parser: transformar TEXTO livre em uma decisão
// =============================================================================
// É aqui que o ReAct em texto sofre. O modelo escreve o que quiser; o parser
// precisa decidir se aquilo é uma ação, uma resposta ou lixo.

type Parsed =
  | { kind: "action"; thought: string; tool: string; input: string; warning?: string }
  | { kind: "final"; thought: string; answer: string }
  | { kind: "error"; reason: string };

function parseReAct(raw: string): Parsed {
  // Modelos às vezes embrulham tudo num bloco de código ou usam **negrito** nos rótulos.
  const text = raw.replace(/```[a-z]*\n?/g, "").replace(/\*\*(Pensamento|Ação|Resposta final):\*\*/g, "$1:");
  const thought = /Pensamento:\s*([\s\S]*?)(?=\n\s*(Ação|Resposta final):|$)/.exec(text)?.[1].trim() ?? "";
  const actions = [...text.matchAll(/^\s*Ação:\s*([a-z_]+)\s*:\s*(.+)$/gm)];
  const final = /Resposta final:\s*([\s\S]+)/.exec(text)?.[1].trim();

  if (actions.length > 1) {
    // Duas ações de uma vez: a 2ª foi escrita sem ver o resultado da 1ª. Rodamos só a 1ª.
    const [, tool, input] = actions[0];
    return { kind: "action", thought, tool, input: input.trim(), warning: `${actions.length} ações no mesmo passo; só a 1ª rodou` };
  }
  if (actions.length === 1) {
    const [, tool, input] = actions[0];
    // Ação E resposta final juntas: o modelo "chutou" a resposta antes de ver a observação.
    const warning = final ? "ação e resposta final no mesmo passo; a resposta foi ignorada" : undefined;
    return { kind: "action", thought, tool, input: input.trim(), warning };
  }
  if (final) return { kind: "final", thought, answer: final };
  if (/^\s*Ação:/m.test(text)) return { kind: "error", reason: 'linha "Ação:" fora do formato "Ação: ferramenta: entrada"' };
  return { kind: "error", reason: 'não achei "Ação:" nem "Resposta final:"' };
}

// =============================================================================
// 3. ReAct em texto
// =============================================================================

const REACT_SYSTEM = `Você responde perguntas usando ferramentas. Ferramentas:
${Object.entries(TOOLS).map(([n, t]) => `- ${n}: ${t.desc}`).join("\n")}

Responda SEMPRE em um destes dois formatos, e nada mais:

Pensamento: <o que você sabe e o que falta>
Ação: <ferramenta>: <entrada>

ou, quando já tiver tudo:

Pensamento: <por que já dá para responder>
Resposta final: <resposta em português, com o número>

Uma ação por vez. Nunca escreva "Observação:": ela vem de mim, depois de rodar a ferramenta.
Não faça contas de cabeça: use a ferramenta calcular.`;

type RunStats = { answer: string | null; steps: number; formatErrors: number; toolErrors: number; tokens: number };

async function reactText(question: string, log = console.log): Promise<RunStats> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: `Pergunta: ${question}` }];
  const st: RunStats = { answer: null, steps: 0, formatErrors: 0, toolErrors: 0, tokens: 0 };

  for (let step = 1; step <= MAX_STEPS; step++) {
    st.steps = step;
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: 4000,
      output_config: { effort: "low" },
      system: REACT_SYSTEM,
      // A trava do ReAct em texto: se o modelo começar a escrever "Observação:",
      // a API corta ali. Sem isso, ele INVENTA o resultado da ferramenta.
      stop_sequences: ["Observação:"],
      messages,
    });
    st.tokens += msg.usage.input_tokens + msg.usage.output_tokens;
    const raw = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
    messages.push({ role: "assistant", content: raw || "(vazio)" });
    if (msg.stop_reason === "stop_sequence") log(`  (cortado no stop sequence: o modelo ia inventar a observação)`);

    const p = parseReAct(raw);
    if (p.kind === "final") {
      log(`passo ${step}: ✓ resposta final`);
      st.answer = p.answer;
      return st;
    }
    let observation: string;
    if (p.kind === "error") {
      st.formatErrors++;
      observation = `Erro de formato: ${p.reason}. Responda no formato pedido.`;
      log(`passo ${step}: ✗ formato: ${p.reason}\n  saída: ${JSON.stringify(raw.slice(0, 160))}`);
    } else {
      const r = runTool(p.tool, p.input);
      if (!r.ok) st.toolErrors++;
      observation = r.out;
      log(`passo ${step}: ${p.thought.slice(0, 90)}${p.thought.length > 90 ? "…" : ""}`);
      log(`  → ${p.tool}(${p.input}) = ${r.out}${p.warning ? `   ⚠ ${p.warning}` : ""}`);
    }
    messages.push({ role: "user", content: `Observação: ${observation}` });
  }
  log(`✗ parou no limite de ${MAX_STEPS} passos`);
  return st;
}

// =============================================================================
// 4. O mesmo agente com tool use nativo
// =============================================================================
// O que muda: (1) a ação vem num bloco tool_use com JSON validado (strict),
// não num texto que eu preciso adivinhar; (2) o "pare antes da observação" é
// o stop_reason "tool_use"; (3) várias ações independentes podem vir juntas
// (chamadas paralelas), cada uma com um id para casar com o resultado.

const NATIVE_TOOLS: Anthropic.Tool[] = Object.entries(TOOLS).map(([name, t]) => ({
  name,
  description: t.desc,
  strict: true,
  input_schema: {
    type: "object",
    properties: { entrada: { type: "string" } },
    required: ["entrada"],
    additionalProperties: false,
  },
}));

async function reactNative(question: string, log = console.log): Promise<RunStats> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];
  const st: RunStats = { answer: null, steps: 0, formatErrors: 0, toolErrors: 0, tokens: 0 };

  for (let step = 1; step <= MAX_STEPS; step++) {
    st.steps = step;
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: 4000,
      output_config: { effort: "low" },
      system: "Responda em português usando as ferramentas. Não faça contas de cabeça: use calcular.",
      tools: NATIVE_TOOLS,
      messages,
    });
    st.tokens += msg.usage.input_tokens + msg.usage.output_tokens;
    messages.push({ role: "assistant", content: msg.content });
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();

    if (msg.stop_reason !== "tool_use") {
      log(`passo ${step}: ✓ ${msg.stop_reason}`);
      st.answer = text;
      return st;
    }
    const calls = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const results: Anthropic.ToolResultBlockParam[] = calls.map((c) => {
      const r = runTool(c.name, (c.input as { entrada: string }).entrada);
      if (!r.ok) st.toolErrors++;
      log(`passo ${step}: → ${c.name}(${(c.input as { entrada: string }).entrada}) = ${r.out}`);
      return { type: "tool_result", tool_use_id: c.id, content: r.out, is_error: !r.ok };
    });
    if (calls.length > 1) log(`  (${calls.length} chamadas no mesmo passo: paralelas)`);
    messages.push({ role: "user", content: results });
  }
  log(`✗ parou no limite de ${MAX_STEPS} passos`);
  return st;
}

// =============================================================================
// 5. Comparação
// =============================================================================

const pop = (c: string) => CITIES[c].populacao;
const area = (c: string) => CITIES[c].area_km2;
const CASES: { q: string; expected: number }[] = [
  { q: "Qual a densidade populacional de Curitiba, em habitantes por km²?", expected: pop("curitiba") / area("curitiba") },
  {
    q: "Quantos habitantes São Paulo tem a mais que Rio de Janeiro e Belo Horizonte somados?",
    expected: pop("são paulo") - pop("rio de janeiro") - pop("belo horizonte"),
  },
  { q: "Se a população de Recife crescer 3% ao ano por 2 anos, quantos habitantes terá?", expected: pop("recife") * 1.03 ** 2 },
  { q: "Quantas vezes a área de Manaus é maior que a de Brasília?", expected: area("manaus") / area("brasília") },
];

// Acerto = algum número da resposta está a menos de 1% do esperado.
function correct(answer: string | null, expected: number): boolean {
  if (!answer) return false;
  const nums = [...answer.matchAll(/-?\d[\d.,]*/g)].map((m) => {
    let s = m[0].replace(/[.,]$/, "");
    // "1.234.567" (milhar com ponto) ou "4.069,0" (decimal com vírgula) ou "1.979"
    if (/,\d+$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
    else s = s.replace(/,/g, "");
    return Number(s);
  });
  return nums.some((n) => Math.abs(n - expected) / Math.abs(expected) < 0.01);
}

async function compare() {
  const quiet = () => {};
  const rows: string[] = [];
  const total = { texto: { ok: 0, steps: 0, fmt: 0, tok: 0 }, nativo: { ok: 0, steps: 0, fmt: 0, tok: 0 } };
  for (const [i, c] of CASES.entries()) {
    for (const [name, fn] of [["texto", reactText], ["nativo", reactNative]] as const) {
      const r = await fn(c.q, quiet);
      const ok = correct(r.answer, c.expected);
      const t = total[name];
      t.ok += ok ? 1 : 0;
      t.steps += r.steps;
      t.fmt += r.formatErrors;
      t.tok += r.tokens;
      rows.push(
        `  ${i + 1} ${name.padEnd(6)} ${ok ? "✓" : "✗"} | ${r.steps} passos | ${r.formatErrors} erros de formato | ${r.toolErrors} erros de ferramenta | ${r.tokens} tokens`,
      );
      console.log(rows.at(-1));
    }
  }
  console.log(`\nesperado: ${CASES.map((c) => c.expected.toFixed(2)).join(" | ")}`);
  for (const [n, t] of Object.entries(total))
    console.log(`${n.padEnd(6)} acertos ${t.ok}/${CASES.length} | ${t.steps} passos | ${t.fmt} erros de formato | ${t.tok} tokens`);
}

// =============================================================================
// 6. O parser contra saídas estranhas (sem API)
// =============================================================================

function parserDemo() {
  const samples: [string, string][] = [
    ["normal", "Pensamento: preciso da população.\nAção: cidade: Curitiba"],
    ["final", "Pensamento: já tenho tudo.\nResposta final: cerca de 4.069 hab/km²."],
    ["markdown", "**Pensamento:** preciso da área.\n**Ação:** cidade: Manaus"],
    ["bloco de código", "```\nPensamento: conta\nAção: calcular: 1770000/435\n```"],
    ["duas ações", "Pensamento: preciso das duas.\nAção: cidade: Manaus\nAção: cidade: Brasília"],
    ["ação + chute", "Pensamento: vou ver.\nAção: cidade: Recife\nResposta final: 1,5 milhão"],
    ["formato errado", "Pensamento: vou usar a calculadora.\nAção: calcular(2+2)"],
    ["só conversa", "Claro! A densidade de Curitiba é alta, cerca de 4 mil por km²."],
  ];
  for (const [name, raw] of samples) {
    const p = parseReAct(raw);
    const desc =
      p.kind === "action"
        ? `ação ${p.tool}("${p.input}")${p.warning ? `  ⚠ ${p.warning}` : ""}`
        : p.kind === "final"
          ? `final "${p.answer}"`
          : `ERRO: ${p.reason}`;
    console.log(`${name.padEnd(16)} → ${desc}`);
  }
  console.log("\ncalculadora:");
  for (const e of ["2+3*4", "2^3^2", "-(1+2)*3", "1770000/435", "10/0", "2+", "process.exit()"]) {
    const r = runTool("calcular", e);
    console.log(`  ${e.padEnd(14)} → ${r.ok ? r.out : "✗ " + r.out}`);
  }
}

// =============================================================================
// 7. Retry: o que o SDK faz com 429, 529 e 400? (servidor falso, sem API)
// =============================================================================
// Em vez de ler a documentação, subimos um servidor HTTP que finge ser a API e
// registramos o que o SDK manda e quando manda. Os cabeçalhos x-stainless-*
// mostram a contagem de tentativas que o próprio SDK envia.

const OK_BODY = {
  id: "msg_falso",
  type: "message",
  role: "assistant",
  model: MODEL,
  content: [{ type: "text", text: "ok" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
};

async function withFakeApi(script: { status: number; headers?: Record<string, string> }[], fn: (c: Anthropic) => Promise<void>) {
  const t0 = performance.now();
  let n = 0;
  const server = createServer((req: IncomingMessage, res) => {
    const step = script[Math.min(n, script.length - 1)];
    n++;
    const ms = Math.round(performance.now() - t0);
    console.log(`    servidor: tentativa ${n} em ${String(ms).padStart(5)} ms | x-stainless-retry-count=${req.headers["x-stainless-retry-count"] ?? "-"} → ${step.status}`);
    req.resume();
    const body =
      step.status === 200
        ? OK_BODY
        : { type: "error", error: { type: step.status === 429 ? "rate_limit_error" : step.status === 529 ? "overloaded_error" : "invalid_request_error", message: `falso ${step.status}` } };
    res.writeHead(step.status, { "content-type": "application/json", ...step.headers });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(new Anthropic({ apiKey: "falso", baseURL: `http://127.0.0.1:${port}`, maxRetries: 3 }));
  } finally {
    server.close();
  }
}

async function ping(c: Anthropic) {
  try {
    const m = await c.messages.create({ model: MODEL, max_tokens: 10, messages: [{ role: "user", content: "oi" }] });
    console.log(`    SDK: ✓ ${m.stop_reason}`);
  } catch (err) {
    // Do mais específico para o mais geral: cada tipo pede uma ação diferente.
    if (err instanceof Anthropic.RateLimitError)
      console.log(`    SDK: ✗ RateLimitError (429) depois das tentativas; retry-after=${err.headers?.get("retry-after")}`);
    else if (err instanceof Anthropic.BadRequestError) console.log(`    SDK: ✗ BadRequestError (400): não adianta tentar de novo, o pedido está errado`);
    else if (err instanceof Anthropic.APIError) console.log(`    SDK: ✗ ${err.constructor.name} status=${err.status}`);
    else throw err;
  }
}

async function retryDemo() {
  console.log("1) 429 duas vezes com retry-after: 1, depois 200");
  await withFakeApi([{ status: 429, headers: { "retry-after": "1" } }, { status: 429, headers: { "retry-after": "1" } }, { status: 200 }], ping);
  console.log("\n2) 529 (sobrecarga) sem retry-after: o SDK espera com backoff exponencial + jitter");
  await withFakeApi([{ status: 529 }, { status: 529 }, { status: 200 }], ping);
  console.log("\n3) 400: erro do pedido, o SDK NÃO tenta de novo");
  await withFakeApi([{ status: 400 }, { status: 200 }], ping);
  console.log("\n4) 429 sempre: as tentativas acabam (maxRetries=3 → 4 tentativas) e o erro chega no seu código");
  await withFakeApi([{ status: 429, headers: { "retry-after": "0" } }], ping);
  console.log("\n5) o servidor manda 'x-should-retry: false' num 529: o SDK obedece o servidor");
  await withFakeApi([{ status: 529, headers: { "x-should-retry": "false" } }, { status: 200 }], ping);
}

// =============================================================================

const [cmd, ...rest] = process.argv.slice(2);
const q = rest.join(" ") || CASES[0].q;
if (cmd === "texto") console.log(`\nresposta: ${(await reactText(q)).answer}`);
else if (cmd === "nativo") console.log(`\nresposta: ${(await reactNative(q)).answer}`);
else if (cmd === "comparar") await compare();
else if (cmd === "parser") parserDemo();
else if (cmd === "retry") await retryDemo();
else console.log("uso: npm run texto|nativo|comparar|parser|retry");
