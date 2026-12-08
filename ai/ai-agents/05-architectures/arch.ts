// =============================================================================
// arch.ts — Lição 5: Arquiteturas de agente
//
// O mesmo mundo (uma rede de lojas: vendas por trimestre + documentos internos)
// e várias formas de organizar o agente:
//
//   npm run rag              # RAG fixo (busca 1 vez) vs RAG agente (busca quantas vezes precisar)
//   npm run react            # ReAct: o modelo decide passo a passo (baseline)
//   npm run plano            # Planner-executor: um modelo planeja, outro executa cada passo
//   npm run dag              # DAG: o plano vira um grafo; o que não depende de nada roda em paralelo
//   npm run ondas            # (sem API) o escalonador do DAG: ondas, ciclo, dependência que falta
//   npm run comparar         # react × plano × dag na mesma tarefa: chamadas, tokens, tempo
//   npm run refletir         # self-critique: autocrítica sem teste × feedback de teste × Reflexion
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { spawnSync } from "node:child_process";
import { z } from "zod";

const STRONG = "claude-opus-5-5";
const CHEAP = "claude-haiku-5-5";
const PRICES: Record<string, { in: number; out: number }> = { [STRONG]: { in: 4, out: 20 }, [CHEAP]: { in: 0.1, out: 0.5 } };
const client = new Anthropic();
const TOOL_LATENCY_MS = 400; // toda ferramenta "demora": é o que torna o paralelismo do DAG visível
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = (m: Anthropic.Message) => m.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();

class Meter {
  calls = 0;
  tokens = 0;
  usd = 0;
  toolCalls = 0;
  t0 = performance.now();
  add(model: string, u: Anthropic.Usage) {
    this.calls++;
    this.tokens += u.input_tokens + u.output_tokens;
    this.usd += (u.input_tokens * PRICES[model].in + u.output_tokens * PRICES[model].out) / 1e6;
  }
  get ms() {
    return Math.round(performance.now() - this.t0);
  }
  line() {
    return `${this.calls} chamadas ao modelo | ${this.toolCalls} ferramentas | ${this.tokens} tokens | US$ ${this.usd.toFixed(4)} | ${this.ms} ms`;
  }
}

// =============================================================================
// 1. O mundo
// =============================================================================

const SALES: Record<string, Record<string, number>> = {
  centro: { Q1: 410_000, Q2: 452_000 },
  norte: { Q1: 280_000, Q2: 343_000 },
  sul: { Q1: 365_000, Q2: 351_000 },
};

// Documentos com informação espalhada de propósito: responder algumas perguntas
// exige ler um documento para saber o que buscar no próximo (multi-hop).
const DOCS = [
  "Prêmio de atendimento 2026: a loja Norte venceu, com nota 9,4 na pesquisa com clientes.",
  "Quadro de gerentes: a loja Centro é gerida por Paulo Reis; a loja Norte por Júlia Matos; a loja Sul por Diego Alves.",
  "Júlia Matos entrou na empresa em 2018 como operadora de caixa e virou gerente em 2023.",
  "Paulo Reis entrou em 2015, vindo da concorrência.",
  "Diego Alves está na empresa desde 2021.",
  "Política de metas: crescimento trimestral acima de 15% dá bônus para a equipe da loja.",
  "A loja Sul passou por reforma em maio, com o setor de bebidas fechado por três semanas.",
  "Manual do caixa: conferir o troco na frente do cliente.",
];

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
function searchDocs(q: string, k = 2): string[] {
  const ws = norm(q).split(/\W+/).filter((w) => w.length > 3);
  return DOCS.map((d) => ({ d, s: ws.filter((w) => norm(d).includes(w)).length }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, k)
    .map((x) => x.d);
}

const ToolArgs = {
  vendas: z.object({ loja: z.enum(["centro", "norte", "sul"]), trimestre: z.enum(["Q1", "Q2"]) }),
  buscar_docs: z.object({ consulta: z.string().describe("palavras-chave") }),
};

async function runTool(name: string, input: unknown, m: Meter): Promise<string> {
  m.toolCalls++;
  await sleep(TOOL_LATENCY_MS);
  if (name === "vendas") {
    const a = ToolArgs.vendas.parse(input);
    return JSON.stringify({ loja: a.loja, trimestre: a.trimestre, receita: SALES[a.loja][a.trimestre] });
  }
  if (name === "buscar_docs") {
    const hits = searchDocs(ToolArgs.buscar_docs.parse(input).consulta);
    return hits.length ? hits.join("\n") : "nada encontrado; tente outras palavras";
  }
  throw new Error(`ferramenta desconhecida: ${name}`);
}

const TOOLS: Anthropic.Tool[] = [
  {
    name: "vendas",
    description: "Receita de uma loja num trimestre de 2026.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { loja: { type: "string", enum: ["centro", "norte", "sul"] }, trimestre: { type: "string", enum: ["Q1", "Q2"] } },
      required: ["loja", "trimestre"],
      additionalProperties: false,
    },
  },
  {
    name: "buscar_docs",
    description: "Busca por palavras-chave nos documentos internos (gerentes, prêmios, políticas). Devolve até 2 trechos.",
    strict: true,
    input_schema: { type: "object", properties: { consulta: { type: "string" } }, required: ["consulta"], additionalProperties: false },
  },
];

// Um loop de agente genérico (o mesmo do tópico 6), reaproveitado por várias arquiteturas.
async function loop(model: string, system: string, task: string, tools: Anthropic.Tool[], m: Meter, log: (s: string) => void, maxSteps = 10) {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: task }];
  for (let i = 0; i < maxSteps; i++) {
    const msg = await client.messages.create({ model, max_tokens: 8000, output_config: { effort: "low" }, system, tools, messages });
    m.add(model, msg.usage);
    messages.push({ role: "assistant", content: msg.content });
    if (msg.stop_reason !== "tool_use") return text(msg);
    const calls = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const results = await Promise.all(
      calls.map(async (c): Promise<Anthropic.ToolResultBlockParam> => {
        try {
          const out = await runTool(c.name, c.input, m);
          log(`    ${c.name}(${JSON.stringify(c.input)})`);
          return { type: "tool_result", tool_use_id: c.id, content: out };
        } catch (e) {
          return { type: "tool_result", tool_use_id: c.id, content: String(e), is_error: true };
        }
      }),
    );
    messages.push({ role: "user", content: results });
  }
  return "(limite de passos)";
}

// =============================================================================
// 2. RAG fixo vs RAG agente
// =============================================================================
// RAG fixo: busca UMA vez com a pergunta do usuário, manda os trechos, responde.
// RAG agente: a busca é uma ferramenta; o modelo busca, lê, e decide a próxima busca.

// Escrita de propósito com palavras diferentes das dos documentos ("comanda a
// unidade" em vez de "gerente da loja"), como um usuário real escreveria.
const MULTI_HOP = "Desde que ano trabalha conosco a pessoa que comanda a unidade que levou o prêmio de atendimento?";

async function ragDemo() {
  console.log(`pergunta: ${MULTI_HOP}\n`);
  console.log("── RAG fixo (1 busca com a pergunta) ──");
  const m1 = new Meter();
  const hits = searchDocs(MULTI_HOP, 3); // gabarito: Norte → Júlia Matos → 2018
  for (const h of hits) console.log(`  trecho: ${h}`);
  const msg = await client.messages.create({
    model: STRONG,
    max_tokens: 4000,
    output_config: { effort: "low" },
    system: "Responda só com base nos trechos. Se faltar informação, diga o que falta.",
    messages: [{ role: "user", content: `Trechos:\n${hits.join("\n")}\n\nPergunta: ${MULTI_HOP}` }],
  });
  m1.add(STRONG, msg.usage);
  console.log(`  resposta: ${text(msg)}\n  ${m1.line()}\n`);

  console.log("── RAG agente (a busca é uma ferramenta) ──");
  const m2 = new Meter();
  const ans = await loop(
    STRONG,
    "Responda usando buscar_docs. A informação pode estar espalhada: use o que achar numa busca para decidir a próxima. Responda só com base no que achou.",
    MULTI_HOP,
    [TOOLS[1]],
    m2,
    console.log,
  );
  console.log(`  resposta: ${ans}\n  ${m2.line()}`);
}

// =============================================================================
// 3. A tarefa de comparação
// =============================================================================

const TASK =
  "Compare a receita de Q1 e Q2 das lojas centro, norte e sul. Diga o crescimento percentual de cada uma, " +
  "qual cresceu mais, se ela bate a meta de bônus da política de metas, e quem é o gerente dela.";
// Gabarito: norte cresceu 22,5% (bate a meta de 15%), gerente Júlia Matos.
const correct = (s: string) => /norte/i.test(s) && /22[,.]5/.test(s) && /júlia/i.test(s);

// --- 3a. ReAct (baseline) ---
async function react(m: Meter, log: (s: string) => void) {
  return loop(STRONG, "Resolva a tarefa usando as ferramentas. Responda em português, curto, com os números.", TASK, TOOLS, m, log);
}

// --- 3b. Planner-executor ---
// O planejador (forte) escreve a lista de passos UMA vez. Um executor (barato)
// faz cada passo com as ferramentas, vendo os resultados dos passos anteriores.
// Se um passo falhar, o planejador refaz o plano do ponto em que parou.
const Plan = z.object({ passos: z.array(z.string()).min(1).max(8) });

async function planExecute(m: Meter, log: (s: string) => void) {
  const plan = async (done: string) => {
    const r = await client.messages.parse({
      model: STRONG,
      max_tokens: 8000,
      output_config: { effort: "low", format: zodOutputFormat(Plan) },
      system:
        `Você planeja; outro agente executa cada passo com as ferramentas: ${TOOLS.map((t) => `${t.name} (${t.description})`).join("; ")}. ` +
        "Escreva passos concretos, um por ferramenta ou cálculo. O último passo é escrever a resposta final.",
      messages: [{ role: "user", content: `Tarefa: ${TASK}${done ? `\n\nJá feito:\n${done}\n\nPlaneje só o que falta.` : ""}` }],
    });
    m.add(STRONG, r.usage);
    return r.parsed_output?.passos ?? [];
  };

  let steps = await plan("");
  log(`  plano: ${steps.length} passos\n${steps.map((s, i) => `    ${i + 1}. ${s}`).join("\n")}`);
  const done: string[] = [];
  let replans = 0;
  while (steps.length) {
    const step = steps.shift()!;
    const out = await loop(
      CHEAP,
      "Você executa UM passo de um plano. Use as ferramentas se precisar. Responda só com o resultado do passo, curto, com os números. Se não conseguir, comece com FALHOU:.",
      `Passo: ${step}\n\nResultados dos passos anteriores:\n${done.join("\n") || "(nenhum)"}`,
      TOOLS,
      m,
      log,
      5,
    );
    log(`  ${out.startsWith("FALHOU") ? "✗" : "✓"} ${step.slice(0, 60)} → ${out.replace(/\n/g, " ").slice(0, 100)}`);
    if (out.startsWith("FALHOU") && replans < 2) {
      replans++;
      steps = await plan(done.join("\n"));
      log(`  ↻ replanejado (${steps.length} passos)`);
      continue;
    }
    done.push(`${step}: ${out}`);
  }
  return done.at(-1)?.split(": ").slice(1).join(": ") ?? "";
}

// --- 3c. DAG ---
// O planejador devolve um GRAFO: cada nó é uma chamada de ferramenta com
// argumentos fixos e a lista de nós de que depende. O código roda o grafo em
// "ondas": tudo que já tem as dependências prontas roda junto (Promise.all).
// Só o último passo (juntar) chama o modelo de novo. É a ideia do LLMCompiler
// (Kim et al., 2023): planejar tudo de uma vez, executar sem o modelo no meio.
const DagPlan = z.object({
  nos: z.array(
    z.object({
      id: z.string(),
      ferramenta: z.enum(["vendas", "buscar_docs"]),
      argumentos: z.object({
        loja: z.enum(["centro", "norte", "sul"]).nullable(),
        trimestre: z.enum(["Q1", "Q2"]).nullable(),
        consulta: z.string().nullable(),
      }),
      depende_de: z.array(z.string()),
    }),
  ),
});
type DagNode = z.infer<typeof DagPlan>["nos"][number];

// Ordena em ondas (algoritmo de Kahn). Erros que o planejador pode cometer:
// dependência que não existe, ciclo. Os dois são detectados aqui, ANTES de rodar.
function waves(nodes: { id: string; depende_de: string[] }[]): string[][] {
  const ids = new Set(nodes.map((n) => n.id));
  for (const n of nodes) for (const d of n.depende_de) if (!ids.has(d)) throw new Error(`nó ${n.id} depende de "${d}", que não existe`);
  const pending = new Map(nodes.map((n) => [n.id, new Set(n.depende_de)]));
  const out: string[][] = [];
  while (pending.size) {
    const ready = [...pending].filter(([, deps]) => deps.size === 0).map(([id]) => id);
    if (!ready.length) throw new Error(`ciclo entre: ${[...pending.keys()].join(", ")}`);
    out.push(ready);
    for (const id of ready) pending.delete(id);
    for (const deps of pending.values()) for (const id of ready) deps.delete(id);
  }
  return out;
}

async function dag(m: Meter, log: (s: string) => void) {
  const r = await client.messages.parse({
    model: STRONG,
    max_tokens: 8000,
    output_config: { effort: "low", format: zodOutputFormat(DagPlan) },
    system:
      "Transforme a tarefa num grafo de chamadas de ferramenta. Ferramentas: vendas(loja, trimestre) e buscar_docs(consulta). " +
      "Preencha só os argumentos da ferramenta do nó (os outros null). Coloque em depende_de só o que for realmente necessário antes: " +
      "o que não depende de nada roda em paralelo. Não inclua cálculos nem a resposta final: isso é feito depois, com todos os resultados.",
    messages: [{ role: "user", content: TASK }],
  });
  m.add(STRONG, r.usage);
  const nodes = r.parsed_output?.nos ?? [];
  const order = waves(nodes);
  log(`  grafo: ${nodes.length} nós em ${order.length} onda(s): ${order.map((w) => `[${w.join(" ")}]`).join(" → ")}`);
  const results: Record<string, string> = {};
  const byId = new Map<string, DagNode>(nodes.map((n) => [n.id, n]));
  for (const wave of order) {
    const t0 = performance.now();
    await Promise.all(
      wave.map(async (id) => {
        const n = byId.get(id)!;
        const args = Object.fromEntries(Object.entries(n.argumentos).filter(([, v]) => v !== null));
        try {
          results[id] = await runTool(n.ferramenta, args, m);
        } catch (e) {
          results[id] = `ERRO: ${e}`;
        }
      }),
    );
    log(`    onda [${wave.join(" ")}] em ${Math.round(performance.now() - t0)} ms`);
  }
  const join = await client.messages.create({
    model: STRONG,
    max_tokens: 8000,
    output_config: { effort: "low" },
    system: "Responda a tarefa usando só os resultados. Faça as contas com cuidado. Em português, curto.",
    messages: [{ role: "user", content: `Tarefa: ${TASK}\n\nResultados:\n${Object.entries(results).map(([k, v]) => `${k}: ${v}`).join("\n")}` }],
  });
  m.add(STRONG, join.usage);
  return text(join);
}

function wavesDemo() {
  const ok = [
    { id: "v1", depende_de: [] },
    { id: "v2", depende_de: [] },
    { id: "v3", depende_de: [] },
    { id: "d1", depende_de: [] },
    { id: "d2", depende_de: ["v1", "v2", "v3"] }, // "busque o gerente da loja que mais cresceu": precisa das vendas antes
  ];
  console.log(`ondas: ${waves(ok).map((w) => `[${w.join(" ")}]`).join(" → ")}`);
  console.log(`tempo com ${TOOL_LATENCY_MS} ms por ferramenta: em ondas ≈ ${waves(ok).length * TOOL_LATENCY_MS} ms; em sequência ≈ ${ok.length * TOOL_LATENCY_MS} ms`);
  for (const [name, bad] of [
    ["ciclo", [{ id: "a", depende_de: ["b"] }, { id: "b", depende_de: ["a"] }]],
    ["dependência que não existe", [{ id: "a", depende_de: ["z"] }]],
  ] as const) {
    try {
      waves(bad.map((n) => ({ ...n, depende_de: [...n.depende_de] })));
    } catch (e) {
      console.log(`${name}: ✗ ${(e as Error).message}`);
    }
  }
  console.log(`\nRepare: no DAG o nó d2 só pode ter argumentos FIXOS ("gerente loja norte") se o planejador já souber a resposta.`);
  console.log(`Um DAG estático não serve quando o próximo passo depende do valor de um resultado: aí volta o ReAct ou o replanejamento.`);
}

async function compare() {
  const archs: [string, (m: Meter, log: (s: string) => void) => Promise<string>][] = [
    ["react", react],
    ["plano", planExecute],
    ["dag", dag],
  ];
  const rows: string[] = [];
  for (const [name, fn] of archs) {
    const m = new Meter();
    const ans = await fn(m, () => {});
    rows.push(`${name.padEnd(6)} ${correct(ans) ? "✓" : "✗"} | ${m.line()}`);
    console.log(rows.at(-1));
  }
}

// =============================================================================
// 4. Self-critique: autocrítica, feedback de teste e Reflexion
// =============================================================================
// O modelo (barato, para errar mais) escreve uma função. Três jeitos de melhorar:
//   autocritica  o próprio modelo revisa o código, SEM rodar nada
//   testes       roda testes escondidos; o modelo recebe as falhas e tenta de novo
//   reflexion    como "testes", mas antes de tentar de novo o modelo escreve uma
//                reflexão ("o que eu errei e o que vou fazer diferente"), que fica
//                guardada e vai em todas as tentativas seguintes (Shinn et al., 2023)
// No fim, os três são medidos pelos MESMOS testes escondidos.

const SPEC = `Escreva em JavaScript a função duracaoEmSegundos(s) que converte uma duração ISO 8601 em segundos.
Exemplos: "PT1H30M" → 5400; "P1DT2H" → 93600; "PT45S" → 45.
Siga a norma à risca. Entradas inválidas, ou cuja duração em segundos não é fixa, devem lançar erro.
Devolva só o código da função, sem markdown e sem exemplos de uso.`;

const HIDDEN_TESTS: [string, number | "erro"][] = [
  ["PT1H30M", 5400],
  ["P1DT2H", 93600],
  ["PT45S", 45],
  ["P2W", 1209600], // semanas
  ["PT1.5S", 1.5], // fração
  ["PT0S", 0],
  ["P1D", 86400], // sem a parte T
  ["PT", "erro"], // T sem nada depois: inválido
  ["1H", "erro"], // sem o P
  ["P1M", "erro"], // mês tem duração variável: a função deve recusar
];

function runTests(code: string): { passed: number; failures: string[] } {
  const harness = `${code}
const tests = ${JSON.stringify(HIDDEN_TESTS)};
const failures = [];
for (const [input, expected] of tests) {
  try {
    const got = duracaoEmSegundos(input);
    if (expected === "erro") failures.push(input + ": devia lançar erro, devolveu " + got);
    else if (got !== expected) failures.push(input + ": esperado " + expected + ", veio " + got);
  } catch (e) {
    if (expected !== "erro") failures.push(input + ": lançou " + e.message);
  }
}
console.log(JSON.stringify(failures));`;
  const r = spawnSync(process.execPath, ["--permission", "-e", harness], { timeout: 3000, env: {}, encoding: "utf8" });
  if (r.status !== 0) return { passed: 0, failures: [`o código nem rodou: ${(r.stderr || "timeout").split("\n").find((l) => /Error/.test(l)) ?? "erro"}`] };
  const failures = JSON.parse(r.stdout.trim().split("\n").at(-1) || "[]") as string[];
  return { passed: HIDDEN_TESTS.length - failures.length, failures };
}

async function gen(messages: Anthropic.MessageParam[], m: Meter, system = "Você é um programador cuidadoso.") {
  const msg = await client.messages.create({ model: CHEAP, max_tokens: 8000, output_config: { effort: "low" }, system, messages });
  m.add(CHEAP, msg.usage);
  return text(msg).replace(/^```[a-z]*\n?|```$/gm, "").trim();
}

async function selfCritique(mode: "autocritica" | "testes" | "reflexion", rounds = 3) {
  const m = new Meter();
  const reflections: string[] = [];
  let code = await gen([{ role: "user", content: SPEC }], m);
  const history: string[] = []; // nota de cada rodada nos testes escondidos
  let t = runTests(code);
  for (let r = 1; ; r++) {
    history.push(`${t.passed}/${HIDDEN_TESTS.length}`);
    if (t.failures.length === 0 || r === rounds) break;
    let feedback: string;
    if (mode === "autocritica") {
      // Sem sinal externo: o modelo só lê o próprio código.
      feedback = await gen([{ role: "user", content: `${SPEC}\n\nCódigo:\n${code}\n\nRevise criticamente: liste problemas e casos de borda que ele não trata.` }], m);
    } else {
      feedback = `Testes que falharam:\n${t.failures.join("\n")}`;
      if (mode === "reflexion") {
        const refl = await gen(
          [{ role: "user", content: `${SPEC}\n\nSeu código:\n${code}\n\n${feedback}\n\nEm 2 frases: qual foi a causa do erro e que regra você vai seguir na próxima tentativa?` }],
          m,
        );
        reflections.push(refl);
        feedback += `\n\nSuas reflexões das tentativas anteriores:\n${reflections.map((x, i) => `${i + 1}. ${x}`).join("\n")}`;
      }
    }
    code = await gen([{ role: "user", content: `${SPEC}\n\nTentativa anterior:\n${code}\n\n${feedback}\n\nEscreva a versão corrigida.` }], m);
    t = runTests(code);
  }
  return { history, final: t, m, reflections };
}

async function reflectDemo() {
  for (const mode of ["autocritica", "testes", "reflexion"] as const) {
    const r = await selfCritique(mode);
    console.log(`${mode.padEnd(11)} rodadas: ${r.history.join(" → ")} | ${r.m.line()}`);
    if (r.final.failures.length) console.log(`            ainda falha: ${r.final.failures.slice(0, 3).join(" | ")}`);
    for (const x of r.reflections) console.log(`            reflexão: ${x.replace(/\n/g, " ").slice(0, 140)}`);
  }
}

// =============================================================================

const cmd = process.argv[2];
const log = console.log;
if (cmd === "rag") await ragDemo();
else if (cmd === "react" || cmd === "plano" || cmd === "dag") {
  const m = new Meter();
  const ans = await (cmd === "react" ? react : cmd === "plano" ? planExecute : dag)(m, log);
  console.log(`\n${ans}\n\n${correct(ans) ? "✓" : "✗"} ${m.line()}`);
} else if (cmd === "ondas") wavesDemo();
else if (cmd === "comparar") await compare();
else if (cmd === "refletir") await reflectDemo();
else console.log("uso: npm run rag|react|plano|dag|ondas|comparar|refletir");
