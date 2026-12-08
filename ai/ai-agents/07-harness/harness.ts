// =============================================================================
// harness.ts — Lição 7: Harness engineering e frameworks
//
// "Harness" é tudo em volta do modelo: o loop, as ferramentas, quando parar,
// onde salvar o estado, como retomar, quem aprova o quê. Frameworks (LangGraph,
// CrewAI, o Tool Runner do SDK...) são harnesses prontos. Para entender o que
// eles fazem, este arquivo constrói um mini-LangGraph em ~100 linhas e roda o
// mesmo agente nele e no Tool Runner do SDK.
//
//   npm run desenhar                     # (sem API) o grafo do agente, em Mermaid
//   npm run grafo -- "tarefa"            # roda o agente no mini-framework (thread nova)
//   npm run retomar -- sim|nao           # responde a aprovação pendente e continua
//   CAIR_EM=3 npm run grafo -- "tarefa"  # o processo "morre" no 3º nó; depois: npm run retomar
//   npm run estado                       # (sem API) o checkpoint salvo: em que nó parou, histórico
//   npm run runner -- "tarefa"           # o mesmo agente no Tool Runner do SDK (APROVAR=sim|nao)
//   npm run espiar                       # (sem API) o Tool Runner contra uma API falsa: o que ele manda?
//   npm run simular                      # (sem API) grafo de brinquedo: crash, retomada e e-mail duplicado
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve, sep } from "node:path";
import { z } from "zod";

const MODEL = "claude-opus-5-5";
const WORKSPACE = resolve("workspace");
const CHECKPOINTS = resolve("checkpoints");
const THREAD = "t1";
const MAX_STEPS = 10;

// =============================================================================
// 1. O mini-framework: grafo de estados com checkpoint e interrupção
// =============================================================================
// As 4 ideias do LangGraph, sem o LangGraph:
//   nó         função (estado) → pedaço do estado que mudou
//   aresta     de onde para onde; pode ser uma função do estado (condicional)
//   checkpoint depois de CADA nó, o estado inteiro vai para o disco
//   interrupt  antes de certos nós, o grafo para, salva, e espera alguém retomar

const END = "__fim__";
type NodeFn<S> = (s: S) => Promise<Partial<S>>;
type Edge<S> = string | ((s: S) => string);
type Checkpoint<S> = { thread: string; next: string; state: S; status: "rodando" | "interrompido" | "fim"; log: { node: string; at: string }[] };

class Graph<S> {
  private nodes = new Map<string, NodeFn<S>>();
  private edges = new Map<string, Edge<S>>();
  private interrupts = new Map<string, (s: S) => boolean>();
  private entry = "";

  node(name: string, fn: NodeFn<S>) {
    this.nodes.set(name, fn);
    if (!this.entry) this.entry = name;
    return this;
  }
  edge(from: string, to: Edge<S>) {
    this.edges.set(from, to);
    return this;
  }
  interruptBefore(name: string, when: (s: S) => boolean = () => true) {
    this.interrupts.set(name, when);
    return this;
  }

  private file(thread: string) {
    return resolve(CHECKPOINTS, `${thread}.json`);
  }
  load(thread: string): Checkpoint<S> | null {
    return existsSync(this.file(thread)) ? JSON.parse(readFileSync(this.file(thread), "utf8")) : null;
  }
  // Escreve num arquivo temporário e renomeia: se o processo morrer no meio da
  // escrita, o checkpoint antigo continua inteiro (rename é atômico no mesmo disco).
  private save(cp: Checkpoint<S>) {
    mkdirSync(CHECKPOINTS, { recursive: true });
    const tmp = this.file(cp.thread) + ".tmp";
    writeFileSync(tmp, JSON.stringify(cp, null, 2));
    renameSync(tmp, this.file(cp.thread));
  }

  // start: começa do zero. resume: continua do checkpoint, opcionalmente
  // mudando o estado (é assim que a resposta do humano entra no grafo).
  async run(thread: string, opts: { start?: S; resume?: Partial<S>; crashAt?: number; log?: (s: string) => void }) {
    const log = opts.log ?? (() => {});
    let cp: Checkpoint<S>;
    if (opts.start) cp = { thread, next: this.entry, state: opts.start, status: "rodando", log: [] };
    else {
      const loaded = this.load(thread);
      if (!loaded) throw new Error(`não há checkpoint para a thread ${thread}`);
      if (loaded.status === "fim") throw new Error("essa thread já terminou");
      cp = { ...loaded, status: "rodando", state: { ...loaded.state, ...opts.resume } };
      log(`↻ retomando a thread ${thread} no nó "${cp.next}" (${cp.log.length} nós já rodados)`);
    }
    let executed = 0;
    let skipInterrupt = !!opts.resume; // quem retoma está respondendo à interrupção

    while (cp.next !== END) {
      const when = this.interrupts.get(cp.next);
      if (when && when(cp.state) && !skipInterrupt) {
        cp.status = "interrompido";
        this.save(cp);
        log(`⏸ interrompido antes de "${cp.next}": aguardando aprovação (npm run retomar -- sim|nao)`);
        return cp;
      }
      skipInterrupt = false;
      const fn = this.nodes.get(cp.next);
      if (!fn) throw new Error(`nó "${cp.next}" não existe`);
      const update = await fn(cp.state);
      executed++;
      // Simula o processo morrendo DEPOIS de o nó rodar e ANTES do checkpoint.
      // É o pior momento: o efeito aconteceu, mas o disco não sabe.
      if (opts.crashAt && executed === opts.crashAt) throw new Error(`💥 processo morreu depois do nó "${cp.next}" (antes de salvar)`);
      cp.state = { ...cp.state, ...update };
      cp.log.push({ node: cp.next, at: new Date().toISOString() });
      const e = this.edges.get(cp.next) ?? END;
      cp.next = typeof e === "function" ? e(cp.state) : e;
      this.save(cp);
    }
    cp.status = "fim";
    this.save(cp);
    return cp;
  }

  mermaid() {
    const lines = ["graph TD", `  inicio([início]) --> ${this.entry}`];
    for (const [from, to] of this.edges) {
      if (typeof to === "string") lines.push(`  ${from} --> ${to === END ? "fim([fim])" : to}`);
      else lines.push(`  ${from} -. "tool_use?" .-> ${to.toString().match(/"(\w+)"/g)?.map((x) => x.replace(/"/g, "")).join(" & ") ?? "?"}`, `  ${from} -. "senão" .-> fim([fim])`);
    }
    for (const n of this.interrupts.keys()) lines.push(`  ${n}:::pausa`, "  classDef pausa stroke-dasharray: 5 5");
    return lines.join("\n");
  }
}

// =============================================================================
// 2. O agente: ferramentas de arquivo, com "escrever" precisando de aprovação
// =============================================================================

if (!existsSync(WORKSPACE)) {
  mkdirSync(WORKSPACE);
  writeFileSync(resolve(WORKSPACE, "reuniao.md"), "# Reunião 02/12\n\n- Ana revisa o PR até sexta.\n- Bruno atualiza a doc da API.\n- Decidido: congelar deploys na Black Friday.\n");
  writeFileSync(resolve(WORKSPACE, "bugs.txt"), "BUG-12 checkout lento, Bruno, prazo 20/12\nBUG-13 logout some no Safari, ninguém\n");
}

const inside = (p: string) => {
  const full = resolve(WORKSPACE, p);
  if (!full.startsWith(WORKSPACE + sep)) throw new Error(`"${p}" fora da pasta de trabalho`);
  return full;
};
const FILE_TOOLS = {
  listar: { desc: "Lista os arquivos da pasta de trabalho.", schema: z.object({}), run: () => readdirSync(WORKSPACE).join("\n") },
  ler: { desc: "Lê um arquivo da pasta de trabalho.", schema: z.object({ caminho: z.string() }), run: (i: { caminho: string }) => readFileSync(inside(i.caminho), "utf8") },
  escrever: {
    desc: "Cria ou substitui um arquivo na pasta de trabalho. Precisa de aprovação do usuário.",
    schema: z.object({ caminho: z.string(), conteudo: z.string() }),
    run: (i: { caminho: string; conteudo: string }) => {
      writeFileSync(inside(i.caminho), i.conteudo);
      return `ok: ${i.conteudo.length} caracteres em ${i.caminho}`;
    },
  },
};
type ToolName = keyof typeof FILE_TOOLS;
const DANGEROUS: ToolName[] = ["escrever"];
const SYSTEM = "Você trabalha nos arquivos de uma pasta usando as ferramentas. Leia antes de usar o conteúdo. Quando terminar, responda em português com um resumo curto.";

const API_TOOLS: Anthropic.Tool[] = Object.entries(FILE_TOOLS).map(([name, t]) => ({
  name,
  description: t.desc,
  input_schema: z.toJSONSchema(t.schema) as Anthropic.Tool.InputSchema,
}));

// --- O estado do grafo: tudo que precisa sobreviver a um crash ---
type AgentState = { messages: Anthropic.MessageParam[]; steps: number; decision: "sim" | "nao" | null };

const lastAssistant = (s: AgentState) => [...s.messages].reverse().find((m) => m.role === "assistant");
const pendingCalls = (s: AgentState): Anthropic.ToolUseBlock[] => {
  const c = lastAssistant(s)?.content;
  return Array.isArray(c) ? c.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use") : [];
};
const needsApproval = (s: AgentState) => pendingCalls(s).some((c) => DANGEROUS.includes(c.name as ToolName));

const client = new Anthropic();

function buildAgentGraph(log: (s: string) => void) {
  return new Graph<AgentState>()
    .node("modelo", async (s) => {
      const msg = await client.messages.create({ model: MODEL, max_tokens: 8000, output_config: { effort: "low" }, system: SYSTEM, tools: API_TOOLS, messages: s.messages });
      for (const b of msg.content) {
        if (b.type === "text" && b.text.trim()) log(`🤖 ${b.text.trim()}`);
        if (b.type === "tool_use") log(`   pede ${b.name}(${JSON.stringify(b.input).slice(0, 80)})`);
      }
      return { messages: [...s.messages, { role: "assistant", content: msg.content }], steps: s.steps + 1 };
    })
    .node("ferramentas", async (s) => {
      const results = pendingCalls(s).map((c): Anthropic.ToolResultBlockParam => {
        if (DANGEROUS.includes(c.name as ToolName) && s.decision !== "sim")
          return { type: "tool_result", tool_use_id: c.id, is_error: true, content: "O usuário NÃO aprovou esta ação. Não tente de novo; diga o que faria." };
        try {
          const t = FILE_TOOLS[c.name as ToolName];
          if (!t) throw new Error(`ferramenta desconhecida: ${c.name}`);
          const out = t.run(t.schema.parse(c.input) as never);
          log(`   ✓ ${c.name}`);
          return { type: "tool_result", tool_use_id: c.id, content: out };
        } catch (e) {
          return { type: "tool_result", tool_use_id: c.id, is_error: true, content: String(e) };
        }
      });
      // A decisão vale só para ESTA leva de chamadas: a próxima escrita pede de novo.
      return { messages: [...s.messages, { role: "user", content: results }], decision: null };
    })
    .edge("modelo", (s) => (pendingCalls(s).length && s.steps < MAX_STEPS ? "ferramentas" : END))
    .edge("ferramentas", "modelo")
    .interruptBefore("ferramentas", needsApproval);
}

const DEFAULT_TASK = "Leia os arquivos e escreva pendencias.md com as tarefas em aberto: o que é, quem e o prazo.";

async function graphRun(task: string) {
  rmSync(resolve(CHECKPOINTS, `${THREAD}.json`), { force: true });
  const crashAt = process.env.CAIR_EM ? Number(process.env.CAIR_EM) : undefined;
  const g = buildAgentGraph(console.log);
  try {
    const cp = await g.run(THREAD, { start: { messages: [{ role: "user", content: task }], steps: 0, decision: null }, crashAt, log: console.log });
    console.log(`\nstatus: ${cp.status} | nós rodados: ${cp.log.map((l) => l.node).join(" → ")}`);
  } catch (e) {
    console.log(`\n${(e as Error).message}`);
    const cp = g.load(THREAD);
    console.log(`checkpoint no disco: próximo nó "${cp?.next}", ${cp?.log.length ?? 0} nós salvos. Rode: npm run retomar`);
  }
}

async function graphResume(decision?: string) {
  const g = buildAgentGraph(console.log);
  const d = decision === "sim" || decision === "nao" ? decision : null;
  const cp = await g.run(THREAD, { resume: d ? { decision: d } : {}, log: console.log });
  console.log(`\nstatus: ${cp.status} | nós rodados: ${cp.log.map((l) => l.node).join(" → ")}`);
}

function showState() {
  const g = buildAgentGraph(() => {});
  const cp = g.load(THREAD);
  if (!cp) return console.log("nenhum checkpoint: rode npm run grafo");
  console.log(`thread ${cp.thread} | status ${cp.status} | próximo nó: ${cp.next} | passos do modelo: ${cp.state.steps}`);
  for (const l of cp.log) console.log(`  ${l.at}  ${l.node}`);
  const pend = pendingCalls(cp.state);
  if (cp.status === "interrompido") console.log(`pendente: ${pend.map((c) => `${c.name}(${JSON.stringify(c.input).slice(0, 60)})`).join(", ")}`);
  console.log(`mensagens no estado: ${cp.state.messages.length} (≈ ${JSON.stringify(cp.state.messages).length} bytes)`);
}

// =============================================================================
// 3. O mesmo agente no Tool Runner do SDK
// =============================================================================
// O SDK faz o loop: chama o modelo, roda as ferramentas, devolve os resultados,
// repete até não haver mais tool_use (ou bater max_iterations). O que sobra
// para você: definir ferramentas e, se quiser, olhar cada mensagem no for-await.
// O que NÃO vem pronto: checkpoint em disco, retomar depois de um crash,
// pausar para um humano aprovar sem bloquear o processo.

function runnerTools(approve: () => boolean) {
  return [
    betaZodTool({ name: "listar", description: FILE_TOOLS.listar.desc, inputSchema: FILE_TOOLS.listar.schema, run: () => FILE_TOOLS.listar.run() }),
    betaZodTool({ name: "ler", description: FILE_TOOLS.ler.desc, inputSchema: FILE_TOOLS.ler.schema, run: (i) => FILE_TOOLS.ler.run(i) }),
    betaZodTool({
      name: "escrever",
      description: FILE_TOOLS.escrever.desc,
      inputSchema: FILE_TOOLS.escrever.schema,
      // A aprovação fica DENTRO da ferramenta: a única porta que o runner deixa aberta.
      // Funciona, mas o processo fica parado esperando; não dá para fechar e voltar amanhã.
      run: (i) => (approve() ? FILE_TOOLS.escrever.run(i) : "O usuário NÃO aprovou esta ação."),
    }),
  ];
}

async function runnerRun(task: string) {
  const approve = () => {
    const ok = (process.env.APROVAR ?? "sim") === "sim";
    console.log(`   ⏸ aprovação para escrever? ${ok ? "sim" : "não"} (APROVAR=${process.env.APROVAR ?? "sim"})`);
    return ok;
  };
  const runner = client.beta.messages.toolRunner({
    model: MODEL,
    max_tokens: 8000,
    max_iterations: MAX_STEPS,
    output_config: { effort: "low" },
    system: SYSTEM,
    tools: runnerTools(approve),
    messages: [{ role: "user", content: task }],
  });
  let n = 0;
  for await (const message of runner) {
    n++;
    for (const b of message.content) {
      if (b.type === "text" && b.text.trim()) console.log(`🤖 ${b.text.trim()}`);
      if (b.type === "tool_use") console.log(`   pede ${b.name}(${JSON.stringify(b.input).slice(0, 80)})`);
    }
  }
  const final = await runner.done();
  console.log(`\n${n} mensagens do modelo | stop_reason final: ${final.stop_reason}`);
}

// =============================================================================
// 4. Espiar o Tool Runner contra uma API falsa (sem API)
// =============================================================================
// O servidor falso responde: 1º um tool_use de "ler" com um arquivo que não
// existe, depois end_turn. Registramos o corpo de cada pedido do SDK.

async function spy() {
  const replies = [
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_1", name: "ler", input: { caminho: "nao-existe.md" } }, { type: "tool_use", id: "toolu_2", name: "listar", input: {} }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "Pronto." }] },
  ];
  let n = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body);
      const last = parsed.messages.at(-1);
      console.log(`\npedido ${n + 1}: POST ${req.url}`);
      console.log(`  anthropic-beta: ${req.headers["anthropic-beta"] ?? "-"} | x-stainless-helper: ${req.headers["x-stainless-helper"] ?? "-"}`);
      console.log(`  thread: ${JSON.stringify(parsed.thread ?? null)}`);
      console.log(`  ${parsed.messages.length} mensagem(ns) | system/tools enviados? ${parsed.tools ? `sim (${parsed.tools.map((t: { name: string }) => t.name).join(", ")})` : "não"}`);
      console.log(`  última mensagem (${last.role}): ${JSON.stringify(last.content).slice(0, 260)}`);
      const r = replies[Math.min(n++, replies.length - 1)];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `msg_${n}`, type: "message", role: "assistant", model: MODEL, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, ...r }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const fake = new Anthropic({ apiKey: "falso", baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
  try {
    const final = await fake.beta.messages.toolRunner({
      model: MODEL,
      max_tokens: 100,
      max_iterations: 5,
      tools: runnerTools(() => true),
      messages: [{ role: "user", content: "oi" }],
    });
    console.log(`\nfinal: ${final.stop_reason} — ${JSON.stringify(final.content)}`);
  } finally {
    server.close();
  }
}


// =============================================================================
// 5. O mini-framework sem modelo (sem API): crash, retomada e o efeito duplicado
// =============================================================================
// Um grafo de brinquedo: buscar → enviar (efeito no mundo: grava numa "caixa de
// saída") → registrar. O processo morre logo depois de "enviar". Ao retomar, o
// checkpoint diz que o próximo nó ainda é "enviar": ele roda DE NOVO.

type Toy = { pedido: string; enviado: boolean; idempotencyKey: string };

async function simulate() {
  const outbox = resolve(CHECKPOINTS, "caixa-de-saida.txt");
  mkdirSync(CHECKPOINTS, { recursive: true });
  for (const withKey of [false, true]) {
    rmSync(outbox, { force: true });
    rmSync(resolve(CHECKPOINTS, "toy.json"), { force: true });
    const sent = new Set<string>(); // o "servidor de e-mail" lembra as chaves que já viu
    const g = new Graph<Toy>()
      .node("buscar", async (s) => ({ pedido: s.pedido || "1042" }))
      .node("enviar", async (s) => {
        if (withKey && sent.has(s.idempotencyKey)) return { enviado: true }; // já enviado: não repete
        sent.add(s.idempotencyKey);
        writeFileSync(outbox, (existsSync(outbox) ? readFileSync(outbox, "utf8") : "") + `e-mail do pedido ${s.pedido}\n`);
        return { enviado: true };
      })
      .node("registrar", async () => ({}))
      .edge("buscar", "enviar")
      .edge("enviar", "registrar");
    console.log(`\n── ${withKey ? "COM" : "SEM"} chave de idempotência ──`);
    try {
      await g.run("toy", { start: { pedido: "", enviado: false, idempotencyKey: "pedido-1042-confirmacao" }, crashAt: 2, log: console.log });
    } catch (e) {
      console.log((e as Error).message);
    }
    const cp = await g.run("toy", { resume: {}, log: console.log });
    const emails = readFileSync(outbox, "utf8").trim().split("\n").length;
    console.log(`status: ${cp.status} | nós: ${cp.log.map((l) => l.node).join(" → ")} | e-mails na caixa de saída: ${emails}`);
  }
  console.log(`\nO checkpoint garante que o trabalho CONTINUA. Não garante que cada efeito acontece uma vez só:`);
  console.log(`isso é com a ferramenta (chave de idempotência), não com o framework.`);
}

// =============================================================================

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "desenhar") console.log(buildAgentGraph(() => {}).mermaid());
else if (cmd === "grafo") await graphRun(rest.join(" ") || DEFAULT_TASK);
else if (cmd === "retomar") await graphResume(rest[0]);
else if (cmd === "estado") showState();
else if (cmd === "runner") await runnerRun(rest.join(" ") || DEFAULT_TASK);
else if (cmd === "espiar") await spy();
else if (cmd === "simular") await simulate();
else console.log("uso: npm run desenhar|grafo|retomar|estado|runner|espiar|simular");
