// =============================================================================
// tot.ts — Lição 2: Chain of Thought vs Tree of Thoughts
//
// O problema: o "jogo do 24". Dados 4 números, use cada um uma vez, com
// + - * / e parênteses, para chegar em 24. Ex.: 4 9 10 13 → (10-4)*(13-9) = 24.
// É o mesmo problema do artigo do ToT (Yao et al., 2023), e tem uma vantagem
// rara: a resposta é verificável por código, então não precisamos de juiz.
//
//   npm run resolver                    # (sem API) força bruta: quantos estados existem? quais puzzles são difíceis?
//   npm run direto -- 4 9 10 13         # Opus, uma chamada, resposta direta (o raciocínio fica no thinking)
//   npm run cot -- 4 9 10 13            # Haiku, "pense passo a passo" escrito na resposta
//   npm run tot -- 4 9 10 13            # Haiku, busca em árvore: propor → avaliar → podar → repetir
//   npm run tot -- --oraculo 4 9 10 13  # ToT com avaliador perfeito (código): o teto do método
//   npm run comparar                    # 6 puzzles × 5 estratégias: acerto, chamadas, tokens, custo
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

const STRONG = "claude-opus-5-5";
const CHEAP = "claude-haiku-5-5";
const PRICES: Record<string, { in: number; out: number }> = { [STRONG]: { in: 4, out: 20 }, [CHEAP]: { in: 0.1, out: 0.5 } };
const client = new Anthropic();

class Meter {
  calls = 0;
  tokens = 0;
  usd = 0;
  add(model: string, u: Anthropic.Usage) {
    this.calls++;
    this.tokens += u.input_tokens + u.output_tokens;
    this.usd += (u.input_tokens * PRICES[model].in + u.output_tokens * PRICES[model].out) / 1e6;
  }
}

// =============================================================================
// 1. Aritmética exata com frações (6/(1-3/4) = 24 precisa de 1/4 exato)
// =============================================================================

type Frac = { n: number; d: number };
const gcd = (a: number, b: number): number => (b === 0 ? Math.abs(a) : gcd(b, a % b));
const frac = (n: number, d = 1): Frac => {
  if (d === 0) throw new Error("divisão por zero");
  const g = gcd(n, d) || 1;
  const s = d < 0 ? -1 : 1;
  return { n: (s * n) / g, d: (s * d) / g };
};
const OPS: Record<string, (a: Frac, b: Frac) => Frac> = {
  "+": (a, b) => frac(a.n * b.d + b.n * a.d, a.d * b.d),
  "-": (a, b) => frac(a.n * b.d - b.n * a.d, a.d * b.d),
  "*": (a, b) => frac(a.n * b.n, a.d * b.d),
  "/": (a, b) => frac(a.n * b.d, a.d * b.n),
};
const show = (f: Frac) => (f.d === 1 ? String(f.n) : `${f.n}/${f.d}`);
const is24 = (f: Frac) => f.n === 24 && f.d === 1;

// =============================================================================
// 2. Força bruta: a verdade, e o tamanho da árvore
// =============================================================================
// Um "estado" é o multiconjunto de números que sobraram. Cada passo escolhe 2
// números e 1 operação e troca os dois pelo resultado. 4 números → 3 passos.

type State = { nums: Frac[]; steps: string[] };
const key = (nums: Frac[]) => nums.map(show).sort().join(",");

function expand(s: State): State[] {
  const out: State[] = [];
  for (let i = 0; i < s.nums.length; i++)
    for (let j = 0; j < s.nums.length; j++) {
      if (i === j) continue;
      const rest = s.nums.filter((_, k) => k !== i && k !== j);
      for (const [op, fn] of Object.entries(OPS)) {
        if ((op === "+" || op === "*") && i > j) continue; // comutativas: evita repetir a+b e b+a
        try {
          const r = fn(s.nums[i], s.nums[j]);
          out.push({ nums: [...rest, r], steps: [...s.steps, `${show(s.nums[i])} ${op} ${show(s.nums[j])} = ${show(r)}`] });
        } catch {
          // divisão por zero: galho morto
        }
      }
    }
  return out;
}

const solvableMemo = new Map<string, boolean>();
function solvable(nums: Frac[]): boolean {
  const k = key(nums);
  if (solvableMemo.has(k)) return solvableMemo.get(k)!;
  const r = nums.length === 1 ? is24(nums[0]) : expand({ nums, steps: [] }).some((c) => solvable(c.nums));
  solvableMemo.set(k, r);
  return r;
}

function bruteForce(numbers: number[]) {
  let states = 0;
  const solutions = new Set<string>();
  const walk = (s: State) => {
    states++;
    if (s.nums.length === 1) {
      if (is24(s.nums[0])) solutions.add(s.steps.join(" | "));
      return;
    }
    for (const c of expand(s)) walk(c);
  };
  walk({ nums: numbers.map((n) => frac(n)), steps: [] });
  return { states, solutions: [...solutions] };
}

// =============================================================================
// 3. Verificar uma expressão escrita pelo modelo (sem eval)
// =============================================================================

function check(expr: string, numbers: number[]): { ok: boolean; why: string } {
  const s = expr.replace(/\s+/g, "").replace(/[×x]/g, "*").replace(/÷/g, "/");
  let i = 0;
  const used: number[] = [];
  const atom = (): Frac => {
    if (s[i] === "(") {
      i++;
      const v = sum();
      if (s[i++] !== ")") throw new Error("parêntese aberto");
      return v;
    }
    const m = /^\d+/.exec(s.slice(i));
    if (!m) throw new Error(`esperava número em "${s.slice(i) || "fim"}"`);
    i += m[0].length;
    used.push(Number(m[0]));
    return frac(Number(m[0]));
  };
  const prod = (): Frac => {
    let v = atom();
    while (s[i] === "*" || s[i] === "/") v = OPS[s[i++]](v, atom());
    return v;
  };
  const sum = (): Frac => {
    let v = prod();
    while (s[i] === "+" || s[i] === "-") v = OPS[s[i++]](v, prod());
    return v;
  };
  try {
    const v = sum();
    if (i < s.length) return { ok: false, why: `sobrou "${s.slice(i)}"` };
    const a = [...used].sort((x, y) => x - y).join(",");
    const b = [...numbers].sort((x, y) => x - y).join(",");
    if (a !== b) return { ok: false, why: `usou ${a}, devia usar ${b}` };
    return is24(v) ? { ok: true, why: "= 24" } : { ok: false, why: `dá ${show(v)}, não 24` };
  } catch (e) {
    return { ok: false, why: (e as Error).message };
  }
}

const RULES = "Jogo do 24: use cada um dos 4 números exatamente uma vez, com + - * / e parênteses, para obter exatamente 24.";

// =============================================================================
// 4. Direto e CoT
// =============================================================================

const Answer = z.object({ expressao: z.string().describe("só a expressão, ex.: (10-4)*(13-9)") });

async function direct(numbers: number[], model: string, effort: "low" | "high", m: Meter) {
  const r = await client.messages.parse({
    model,
    max_tokens: 16000,
    output_config: { effort, format: zodOutputFormat(Answer) },
    system: RULES,
    messages: [{ role: "user", content: `Números: ${numbers.join(" ")}` }],
  });
  m.add(model, r.usage);
  return r.parsed_output?.expressao ?? "";
}

// CoT "à moda antiga": o raciocínio escrito na resposta, antes da expressão.
async function cot(numbers: number[], model: string, m: Meter) {
  const msg = await client.messages.create({
    model,
    max_tokens: 16000,
    output_config: { effort: "low" },
    system: `${RULES} Pense passo a passo por escrito: teste combinações e confira as contas. Na última linha escreva só "Expressão: <expressão>".`,
    messages: [{ role: "user", content: `Números: ${numbers.join(" ")}` }],
  });
  m.add(model, msg.usage);
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  return /Expressão:\s*(.+)\s*$/m.exec(text)?.[1].trim() ?? "";
}

// =============================================================================
// 5. Tree of Thoughts (BFS)
// =============================================================================
//
//   nível 0      [4 9 10 13]
//                 │ PROPOR: o modelo sugere até 5 próximos passos
//   nível 1   [9 13 6] [4 13 19] [9 10 52] [4 9 3] ...
//                 │ AVALIAR: o modelo diz se ainda dá 24 (certo/talvez/impossível)
//                 │ PODAR: fica com os B melhores
//   nível 2   [6 4] [9 10 ...] ...
//   nível 3   [24] ✓
//
// O modelo PROPÕE e AVALIA. O código faz as contas, confere se os números
// existem e tira estados repetidos: tudo que o código faz bem, o modelo não faz.

const Proposals = z.object({
  passos: z.array(z.object({ a: z.number(), op: z.enum(["+", "-", "*", "/"]), b: z.number() })).max(5),
});
const Value = z.object({ avaliacao: z.enum(["certo", "talvez", "impossivel"]) });
const SCORE = { certo: 20, talvez: 1, impossivel: 0.001 }; // os pesos do artigo original

async function propose(s: State, model: string, m: Meter): Promise<State[]> {
  const r = await client.messages.parse({
    model,
    max_tokens: 8000,
    output_config: { effort: "low", format: zodOutputFormat(Proposals) },
    system: `${RULES}\nVocê está no meio do jogo. Proponha até 5 próximos passos promissores: escolha 2 dos números que sobraram e uma operação.`,
    messages: [{ role: "user", content: `Números que sobraram: ${s.nums.map(show).join(" ")}` }],
  });
  m.add(model, r.usage);
  const out: State[] = [];
  for (const p of r.parsed_output?.passos ?? []) {
    // O modelo pode citar um número que não existe (alucinação). O código confere.
    const near = (x: Frac, v: number) => Math.abs(x.n / x.d - v) < 1e-3; // 8/3 chega como 2.667
    const ia = s.nums.findIndex((x) => near(x, p.a));
    const ib = s.nums.findIndex((x, k) => k !== ia && near(x, p.b));
    if (ia < 0 || ib < 0) continue;
    try {
      const r2 = OPS[p.op](s.nums[ia], s.nums[ib]);
      out.push({ nums: [...s.nums.filter((_, k) => k !== ia && k !== ib), r2], steps: [...s.steps, `${show(s.nums[ia])} ${p.op} ${show(s.nums[ib])} = ${show(r2)}`] });
    } catch {
      /* divisão por zero */
    }
  }
  return out;
}

async function value(s: State, model: string, m: Meter, oracle: boolean): Promise<number> {
  if (s.nums.length === 1) return is24(s.nums[0]) ? SCORE.certo : 0; // folha: o código sabe
  if (oracle) return solvable(s.nums) ? SCORE.certo : SCORE.impossivel;
  const r = await client.messages.parse({
    model,
    max_tokens: 8000,
    output_config: { effort: "low", format: zodOutputFormat(Value) },
    system: `${RULES}\nAvalie se os números que sobraram ainda podem chegar em 24. "certo" se você achar o caminho, "impossivel" se os números forem pequenos ou grandes demais, "talvez" se não souber.`,
    messages: [{ role: "user", content: `Números que sobraram: ${s.nums.map(show).join(" ")}` }],
  });
  m.add(model, r.usage);
  return SCORE[r.parsed_output?.avaliacao ?? "talvez"];
}

async function tot(numbers: number[], model: string, m: Meter, opts: { breadth?: number; oracle?: boolean; log?: (s: string) => void } = {}) {
  const B = opts.breadth ?? 3;
  const log = opts.log ?? (() => {});
  let frontier: State[] = [{ nums: numbers.map((n) => frac(n)), steps: [] }];
  for (let depth = 1; depth <= 3; depth++) {
    const children = (await Promise.all(frontier.map((s) => propose(s, model, m)))).flat();
    const unique = [...new Map(children.map((c) => [key(c.nums), c])).values()]; // tira estados repetidos
    const scored = await Promise.all(unique.map(async (c) => ({ c, v: await value(c, model, m, !!opts.oracle) })));
    scored.sort((a, b) => b.v - a.v);
    frontier = scored.slice(0, B).map((x) => x.c);
    log(`nível ${depth}: ${children.length} propostas, ${unique.length} únicas → mantém ${frontier.length}`);
    for (const x of scored.slice(0, B)) log(`   [${x.c.nums.map(show).join(" ")}]  valor ${x.v}  (${x.c.steps.at(-1)})`);
    const win = frontier.find((s) => s.nums.length === 1 && is24(s.nums[0]));
    if (win) return win.steps;
    if (frontier.length === 0) return null;
  }
  return null;
}

// =============================================================================
// 6. Demos
// =============================================================================

function solverDemo() {
  const puzzles = [[4, 9, 10, 13], [1, 1, 4, 6], [1, 3, 4, 6], [3, 3, 8, 8], [2, 3, 5, 12], [1, 2, 3, 4], [1, 1, 1, 1]];
  console.log("puzzle         estados  soluções  exemplo");
  for (const p of puzzles) {
    const r = bruteForce(p);
    console.log(`${p.join(" ").padEnd(14)} ${String(r.states).padStart(7)}  ${String(r.solutions.length).padStart(8)}  ${r.solutions[0] ?? "(sem solução)"}`);
  }
  console.log("\nQuanto menos soluções, mais difícil: quem chuta (sem busca) raramente acerta 3 8 8 3.");
  console.log(`check("(10-4)*(13-9)") → ${JSON.stringify(check("(10-4)*(13-9)", [4, 9, 10, 13]))}`);
  console.log(`check("8/(3-8/3)")     → ${JSON.stringify(check("8/(3-8/3)", [3, 3, 8, 8]))}`);
  console.log(`check("4*6")           → ${JSON.stringify(check("4*6", [1, 1, 4, 6]))}`);
}

const PUZZLES = [[4, 9, 10, 13], [1, 1, 4, 6], [1, 3, 4, 6], [3, 3, 8, 8], [2, 3, 5, 12], [5, 5, 5, 1]];

// Cada estratégia devolve só "acertou?". Direto e CoT devolvem uma expressão,
// conferida por check(). O ToT devolve passos já calculados pelo código: se
// achou um caminho, ele chega em 24 por construção.
type Strategy = { name: string; solve: (n: number[], m: Meter) => Promise<boolean> };
const STRATEGIES: Strategy[] = [
  { name: "haiku direto", solve: async (n, m) => check(await direct(n, CHEAP, "low", m), n).ok },
  { name: "haiku cot", solve: async (n, m) => check(await cot(n, CHEAP, m), n).ok },
  { name: "haiku tot", solve: async (n, m) => (await tot(n, CHEAP, m)) !== null },
  { name: "opus direto low", solve: async (n, m) => check(await direct(n, STRONG, "low", m), n).ok },
  { name: "opus direto high", solve: async (n, m) => check(await direct(n, STRONG, "high", m), n).ok },
];

async function compare() {
  const totals = STRATEGIES.map(() => ({ ok: 0, calls: 0, tokens: 0, usd: 0 }));
  for (const p of PUZZLES) {
    const line: string[] = [];
    for (const [k, s] of STRATEGIES.entries()) {
      const m = new Meter();
      const ok = await s.solve(p, m);
      totals[k].ok += +ok;
      totals[k].calls += m.calls;
      totals[k].tokens += m.tokens;
      totals[k].usd += m.usd;
      line.push(ok ? "✓" : "✗");
    }
    console.log(`${p.join(" ").padEnd(12)} ${line.map((l, k) => `${STRATEGIES[k].name}:${l}`).join("  ")}`);
  }
  console.log("");
  for (const [k, s] of STRATEGIES.entries()) {
    const t = totals[k];
    console.log(`${s.name.padEnd(17)} acertos ${t.ok}/${PUZZLES.length} | ${String(t.calls).padStart(3)} chamadas | ${String(t.tokens).padStart(7)} tokens | US$ ${t.usd.toFixed(4)}`);
  }
}

// =============================================================================

const args = process.argv.slice(2);
const cmd = args.shift();
const oracle = args.includes("--oraculo");
const nums = args.filter((a) => /^\d+$/.test(a)).map(Number);
const numbers = nums.length === 4 ? nums : [4, 9, 10, 13];

if (cmd === "resolver") solverDemo();
else if (cmd === "direto" || cmd === "cot") {
  const m = new Meter();
  const e = cmd === "direto" ? await direct(numbers, STRONG, "low", m) : await cot(numbers, CHEAP, m);
  console.log(`expressão: ${e} → ${JSON.stringify(check(e, numbers))}\n${m.calls} chamada(s) | ${m.tokens} tokens | US$ ${m.usd.toFixed(5)}`);
} else if (cmd === "tot") {
  const m = new Meter();
  const steps = await tot(numbers, CHEAP, m, { oracle, log: console.log });
  console.log(steps ? `\n✓ ${steps.join("  →  ")}` : "\n✗ não achou");
  console.log(`${m.calls} chamadas | ${m.tokens} tokens | US$ ${m.usd.toFixed(5)}${oracle ? " (avaliador = código)" : ""}`);
} else if (cmd === "comparar") await compare();
else console.log("uso: npm run resolver|direto|cot|tot|comparar");
