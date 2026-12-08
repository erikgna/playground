// =============================================================================
// obs.ts — Lição 9: Debugging e monitoramento
//
// Um tracer feito à mão, no formato do OpenTelemetry (trace, span, atributos
// gen_ai.*), para entender o que ferramentas como LangSmith, Langfuse, Helicone
// e OpenLLMetry guardam. Depois, o OpenTelemetry que JÁ vem dentro do SDK.
//
//   npm run demo                   # (sem API) agente com modelo falso, instrumentado → traces.jsonl
//   npm run agente -- "pergunta"   # o mesmo agente com a API de verdade → traces.jsonl
//   npm run ver                    # (sem API) a cascata do último trace, com custo por span
//   npm run logs                   # (sem API) os logs estruturados, filtrados pelo trace_id
//   npm run otlp -- --mostrar      # (sem API) o JSON OTLP que seria enviado a um coletor
//   npm run otlp                   # envia para OTLP_URL (padrão http://localhost:4318/v1/traces)
//   npm run sdk                    # (sem API) spans que o PRÓPRIO SDK gera, contra uma API falsa
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const MODEL = "claude-opus-5-5";
const PRICE = { in: 4, out: 20 }; // US$ por 1M tokens
const TRACES = "traces.jsonl";
const LOGS = "logs.jsonl";

// =============================================================================
// 1. O tracer
// =============================================================================
// Um TRACE é uma execução inteira (um pedido do usuário). Um SPAN é um pedaço
// com início e fim (uma chamada ao modelo, uma ferramenta). Spans formam uma
// árvore pelo parentId. Os IDs têm o tamanho do padrão W3C/OTel: trace 16 bytes,
// span 8 bytes, em hexadecimal.
//
// Como um span "sabe" quem é o pai sem passar o pai como parâmetro por todo o
// código? AsyncLocalStorage: um "contexto" que acompanha a execução assíncrona
// (await, Promise.all, setTimeout). É exatamente o que o OpenTelemetry usa no Node.

type Span = {
  traceId: string;
  spanId: string;
  parentId: string | null;
  name: string;
  start: number; // ms desde a época, com fração
  end: number;
  attributes: Record<string, string | number | boolean | string[]>;
  status: "ok" | "erro";
  error?: string;
};

const ctx = new AsyncLocalStorage<Span>();
const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const nowMs = () => performance.timeOrigin + performance.now();

async function withSpan<T>(name: string, attrs: Span["attributes"], fn: (span: Span) => Promise<T>): Promise<T> {
  const parent = ctx.getStore();
  const span: Span = { traceId: parent?.traceId ?? hex(16), spanId: hex(8), parentId: parent?.spanId ?? null, name, start: nowMs(), end: 0, attributes: { ...attrs }, status: "ok" };
  try {
    return await ctx.run(span, () => fn(span)); // dentro de fn, ctx.getStore() é ESTE span
  } catch (e) {
    span.status = "erro";
    span.error = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    span.end = nowMs();
    appendFileSync(TRACES, JSON.stringify(span) + "\n"); // exporta ao terminar (o filho termina antes do pai)
  }
}

// Log estruturado: JSON por linha, com trace_id e span_id pegos do contexto.
// É o que liga "esta linha de log" a "este passo deste pedido".
function log(level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown> = {}) {
  const s = ctx.getStore();
  const line = { ts: new Date().toISOString(), level, msg, trace_id: s?.traceId, span_id: s?.spanId, ...fields };
  appendFileSync(LOGS, JSON.stringify(line) + "\n");
}

// =============================================================================
// 2. O agente instrumentado
// =============================================================================
// Nomes e atributos seguem as convenções semânticas GenAI do OpenTelemetry
// (gen_ai.*). Backends que entendem essas convenções (Langfuse, Datadog,
// Grafana...) mostram tokens, modelo e ferramentas sem configuração extra.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ORDERS: Record<string, object> = { "1042": { cep: "80010-000", peso_kg: 1.2 }, "1043": { cep: "50010-000", peso_kg: 3.5 } };

async function runTool(name: string, input: Record<string, string>): Promise<string> {
  if (name === "buscar_pedido") {
    await sleep(80);
    const o = ORDERS[input.id];
    if (!o) throw new Error(`pedido ${input.id} não existe`);
    return JSON.stringify(o);
  }
  if (name === "cotar_frete") {
    await sleep(input.cep.startsWith("5") ? 1400 : 250); // a transportadora é lenta para o Nordeste
    return JSON.stringify({ prazo_dias: input.cep.startsWith("5") ? 9 : 3, valor: input.cep.startsWith("5") ? 42.5 : 18.9 });
  }
  throw new Error(`ferramenta desconhecida: ${name}`);
}

const TOOLS: Anthropic.Tool[] = [
  { name: "buscar_pedido", description: "Busca CEP e peso de um pedido.", strict: true, input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false } },
  { name: "cotar_frete", description: "Prazo e valor do frete para um CEP.", strict: true, input_schema: { type: "object", properties: { cep: { type: "string" } }, required: ["cep"], additionalProperties: false } },
];

type ModelFn = (p: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;

async function agent(question: string, model: ModelFn, release = "frete@1") {
  return withSpan("invoke_agent suporte", { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "suporte", "app.release": release, "app.user.id": "u_123" }, async (root) => {
    log("info", "pedido recebido", { chars: question.length });
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];
    let totalIn = 0, totalOut = 0;
    for (let step = 1; step <= 6; step++) {
      const msg = await withSpan(
        `chat ${MODEL}`,
        { "gen_ai.operation.name": "chat", "gen_ai.provider.name": "anthropic", "gen_ai.request.model": MODEL, "app.step": step },
        async (span) => {
          const m = await model({ model: MODEL, max_tokens: 4000, output_config: { effort: "low" }, system: "Responda em português, curto. Use as ferramentas.", tools: TOOLS, messages });
          Object.assign(span.attributes, {
            "gen_ai.response.id": m.id,
            "gen_ai.response.model": m.model,
            "gen_ai.response.finish_reasons": [m.stop_reason ?? "?"],
            "gen_ai.usage.input_tokens": m.usage.input_tokens,
            "gen_ai.usage.output_tokens": m.usage.output_tokens,
            "app.cost_usd": (m.usage.input_tokens * PRICE.in + m.usage.output_tokens * PRICE.out) / 1e6,
          });
          return m;
        },
      );
      totalIn += msg.usage.input_tokens;
      totalOut += msg.usage.output_tokens;
      messages.push({ role: "assistant", content: msg.content });
      if (msg.stop_reason !== "tool_use") {
        const answer = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
        Object.assign(root.attributes, { "gen_ai.usage.input_tokens": totalIn, "gen_ai.usage.output_tokens": totalOut, "app.steps": step });
        log("info", "resposta enviada", { steps: step, tokens: totalIn + totalOut });
        return answer;
      }
      const calls = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      // As ferramentas rodam em paralelo. Cada uma abre o seu span, e todos
      // ficam filhos do mesmo pai sem passar nada: o AsyncLocalStorage cuida.
      const results = await Promise.all(
        calls.map((c) =>
          withSpan(`execute_tool ${c.name}`, { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": c.name, "gen_ai.tool.call.id": c.id }, async (span) => {
            try {
              const out = await runTool(c.name, c.input as Record<string, string>);
              return { type: "tool_result" as const, tool_use_id: c.id, content: out };
            } catch (e) {
              // Erro de ferramenta não derruba o agente, mas TEM que aparecer no trace.
              span.status = "erro";
              span.error = (e as Error).message;
              log("warn", "ferramenta falhou", { tool: c.name, error: span.error });
              return { type: "tool_result" as const, tool_use_id: c.id, content: String(e), is_error: true };
            }
          }),
        ),
      );
      messages.push({ role: "user", content: results });
    }
    log("error", "limite de passos");
    throw new Error("limite de passos");
  });
}

// =============================================================================
// 3. Um modelo falso com latência (para rodar sem API)
// =============================================================================

function fakeModel(): ModelFn {
  let n = 0;
  const turns: Partial<Anthropic.Message>[] = [
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_a", name: "buscar_pedido", input: { id: "1042" } }, { type: "tool_use", id: "toolu_b", name: "buscar_pedido", input: { id: "1043" } }, { type: "tool_use", id: "toolu_c", name: "buscar_pedido", input: { id: "9999" } }] as Anthropic.ContentBlock[] },
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_d", name: "cotar_frete", input: { cep: "80010-000" } }, { type: "tool_use", id: "toolu_e", name: "cotar_frete", input: { cep: "50010-000" } }] as Anthropic.ContentBlock[] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "O 1042 chega em 3 dias (R$ 18,90); o 1043, em 9 dias (R$ 42,50). O 9999 não existe.", citations: null }] },
  ];
  return async (p) => {
    const t = turns[Math.min(n++, turns.length - 1)];
    const input = JSON.stringify(p.messages).length / 4 + 400;
    await sleep(600 + 300 * n); // o modelo "pensa"
    return { id: `msg_fake_${n}`, type: "message", role: "assistant", model: MODEL, stop_sequence: null, usage: { input_tokens: Math.round(input), output_tokens: 60 + 40 * n }, ...t } as Anthropic.Message;
  };
}

// =============================================================================
// 4. Visualizar: a cascata (waterfall)
// =============================================================================

const readJsonl = <T>(f: string): T[] => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
function lastTrace(): Span[] {
  const spans = readJsonl<Span>(TRACES);
  const root = [...spans].reverse().find((s) => s.parentId === null);
  return root ? spans.filter((s) => s.traceId === root.traceId) : [];
}

function view() {
  const spans = lastTrace();
  if (!spans.length) return console.log("nenhum trace: rode npm run demo");
  const root = spans.find((s) => !s.parentId)!;
  const total = root.end - root.start;
  const W = 40;
  console.log(`trace ${root.traceId}  (${Math.round(total)} ms)\n`);
  const children = (id: string) => spans.filter((s) => s.parentId === id).sort((a, b) => a.start - b.start);
  const walk = (s: Span, depth: number) => {
    const a = Math.round(((s.start - root.start) / total) * W);
    const b = Math.max(1, Math.round(((s.end - s.start) / total) * W));
    const bar = " ".repeat(a) + (s.status === "erro" ? "✗" : "█").repeat(Math.min(b, W - a));
    const tok = s.attributes["gen_ai.usage.input_tokens"] !== undefined ? ` ${s.attributes["gen_ai.usage.input_tokens"]}→${s.attributes["gen_ai.usage.output_tokens"]} tok` : "";
    const cost = s.attributes["app.cost_usd"] !== undefined ? ` US$${Number(s.attributes["app.cost_usd"]).toFixed(4)}` : "";
    console.log(`${("  ".repeat(depth) + s.name).padEnd(34)} |${bar.padEnd(W)}| ${String(Math.round(s.end - s.start)).padStart(5)} ms${tok}${cost}${s.error ? `  ✗ ${s.error}` : ""}`);
    for (const c of children(s.spanId)) walk(c, depth + 1);
  };
  walk(root, 0);

  // O que um painel calcularia a partir dos mesmos spans:
  const chats = spans.filter((s) => s.attributes["gen_ai.operation.name"] === "chat");
  const toolSpans = spans.filter((s) => s.attributes["gen_ai.operation.name"] === "execute_tool");
  const sum = (xs: Span[]) => xs.reduce((t, s) => t + (s.end - s.start), 0);
  console.log(`\ntempo no modelo: ${Math.round(sum(chats))} ms | em ferramentas (somado): ${Math.round(sum(toolSpans))} ms | total: ${Math.round(total)} ms`);
  console.log(`custo: US$ ${chats.reduce((t, s) => t + Number(s.attributes["app.cost_usd"] ?? 0), 0).toFixed(4)} | erros: ${spans.filter((s) => s.status === "erro").length}`);
  const slow = [...toolSpans].sort((a, b) => b.end - b.start - (a.end - a.start))[0];
  if (slow) console.log(`ferramenta mais lenta: ${slow.name} (${Math.round(slow.end - slow.start)} ms): é ela que segura o passo inteiro`);
}

function logsView() {
  const root = lastTrace().find((s) => !s.parentId);
  if (!root) return console.log("nenhum trace: rode npm run demo");
  const spanNames = new Map(lastTrace().map((s) => [s.spanId, s.name]));
  for (const l of readJsonl<Record<string, unknown>>(LOGS).filter((l) => l.trace_id === root.traceId)) {
    const { ts, level, msg, trace_id, span_id, ...rest } = l;
    console.log(`${String(ts).slice(11, 23)} ${String(level).padEnd(5)} [${spanNames.get(String(span_id)) ?? "?"}] ${msg} ${JSON.stringify(rest)}`);
  }
}

// =============================================================================
// 5. Exportar em OTLP/HTTP JSON (o formato que coletores e backends aceitam)
// =============================================================================
// Montado à mão para ver o formato: tempos em NANOssegundos como string,
// atributos como lista de {key, value: {stringValue|intValue|doubleValue|...}}.

function otlpValue(v: Span["attributes"][string]): Record<string, unknown> {
  if (Array.isArray(v)) return { arrayValue: { values: v.map((x) => ({ stringValue: x })) } };
  if (typeof v === "boolean") return { boolValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
  return { stringValue: v };
}
const nanos = (ms: number) => (BigInt(Math.round(ms * 1000)) * 1000n).toString();

function toOtlp(spans: Span[]) {
  return {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "agente-suporte" } }] },
        scopeSpans: [
          {
            scope: { name: "licao-09-tracer-manual", version: "1.0.0" },
            spans: spans.map((s) => ({
              traceId: s.traceId,
              spanId: s.spanId,
              ...(s.parentId ? { parentSpanId: s.parentId } : {}),
              name: s.name,
              kind: s.name.startsWith("chat") ? 3 : 1, // 3 = CLIENT (chamada a outro serviço), 1 = INTERNAL
              startTimeUnixNano: nanos(s.start),
              endTimeUnixNano: nanos(s.end),
              attributes: Object.entries(s.attributes).map(([key, v]) => ({ key, value: otlpValue(v) })),
              status: s.status === "erro" ? { code: 2, message: s.error } : { code: 1 }, // 2 = ERROR, 1 = OK
            })),
          },
        ],
      },
    ],
  };
}

async function exportOtlp(show: boolean) {
  const spans = lastTrace();
  if (!spans.length) return console.log("nenhum trace: rode npm run demo");
  const body = toOtlp(spans);
  if (show) {
    const one = body.resourceSpans[0].scopeSpans[0].spans.find((s) => s.name.startsWith("chat"));
    console.log(`${spans.length} spans. Um deles, no formato OTLP:\n${JSON.stringify(one, null, 2)}`);
    return;
  }
  const url = process.env.OTLP_URL ?? "http://localhost:4318/v1/traces";
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (process.env.OTLP_AUTH) headers.authorization = process.env.OTLP_AUTH; // ex.: Langfuse usa Basic com as chaves do projeto
  try {
    const r = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    console.log(`POST ${url} → ${r.status} ${await r.text()}`);
  } catch (e) {
    console.log(`não consegui enviar para ${url}: ${(e as Error).message}\nSuba um coletor (ex.: docker run -p 16686:16686 -p 4318:4318 jaegertracing/all-in-one) ou use --mostrar.`);
  }
}

// =============================================================================
// 6. O OpenTelemetry que já vem no SDK (sem API: servidor falso)
// =============================================================================
// Com um TracerProvider registrado, o SDK cria spans sozinho para cada chamada.
// Aqui coletamos em memória e comparamos com os nossos.

async function sdkSpans() {
  const exporter = new InMemorySpanExporter();
  const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  provider.register();
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json", "request-id": "req_falso_123" });
      res.end(JSON.stringify({ id: "msg_falso", type: "message", role: "assistant", model: MODEL, content: [{ type: "text", text: "oi" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 12, output_tokens: 3 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const client = new Anthropic({ apiKey: "falso", baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, openTelemetry: { tracerProvider: provider } });
  try {
    await client.messages.create({ model: MODEL, max_tokens: 10, messages: [{ role: "user", content: "oi" }] });
  } finally {
    server.close();
  }
  await provider.forceFlush();
  const spans = exporter.getFinishedSpans();
  console.log(`o SDK criou ${spans.length} span(s):`);
  for (const s of spans) {
    console.log(`\n  ${s.name}  (kind ${s.kind}, pai: ${s.parentSpanContext?.spanId ?? "nenhum"})`);
    for (const [k, v] of Object.entries(s.attributes)) console.log(`    ${k} = ${JSON.stringify(v)}`);
  }
  console.log(`\nRepare: por padrão (traces.contentMode "metadata_only") o prompt e a resposta NÃO vão para o span; só modelo, tokens e ids.`);
  await provider.shutdown();
}

// =============================================================================

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "demo" || cmd === "agente") {
  writeFileSync(TRACES, "");
  writeFileSync(LOGS, "");
  const model: ModelFn = cmd === "demo" ? fakeModel() : (p) => new Anthropic().messages.create(p);
  const q = rest.join(" ") || "Quanto custa e quando chegam os fretes dos pedidos 1042, 1043 e 9999?";
  console.log(`resposta: ${await agent(q, model)}\n`);
  view();
} else if (cmd === "ver") view();
else if (cmd === "logs") logsView();
else if (cmd === "otlp") await exportOtlp(rest.includes("--mostrar"));
else if (cmd === "sdk") await sdkSpans();
else console.log("uso: npm run demo|agente|ver|logs|otlp|sdk");
