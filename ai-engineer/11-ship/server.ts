// =============================================================================
// server.ts — Tópico 11: Entregar a feature para o usuário
//
// O agente dos tópicos 6 a 8, agora atrás de um servidor HTTP com uma página web:
//
//   1. STREAMING (SSE)    o texto aparece na tela enquanto o modelo escreve
//   2. APROVAÇÃO HUMANA   ferramentas perigosas (apagar nota) esperam um clique
//   3. EXECUÇÃO DURÁVEL   cada passo é salvo em disco: o servidor pode cair e
//                         a execução continua de onde parou
//   4. CANCELAR           o usuário pode parar uma execução no meio
//
//   npm start            # abre em http://localhost:3000
//
// Para ver a durabilidade: peça "apague a nota fornecedor.md", NÃO aprove,
// derrube o servidor (Ctrl+C), suba de novo e recarregue a página. O pedido de
// aprovação continua lá.
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const MODEL = "claude-opus-5-5";
const PORT = Number(process.env.PORT ?? 3000);
const RUNS_DIR = "runs";
const NOTES_FILE = "notas.json";
const MAX_STEPS = 10;

const client = new Anthropic();

// =============================================================================
// PARTE 1 — As ferramentas: as seguras rodam sozinhas, as perigosas pedem aprovação
// =============================================================================

const SEED_NOTES: Record<string, string> = {
  "reuniao-2026-11-11.md": "- PR do login: Ana já revisou e aprovou.\n- Carla vai configurar o alerta de erro 500 até 18/11.\n",
  "bugs.md": "- BUG-12 checkout lento no mobile, responsável: Bruno, prazo 20/11\n- BUG-13 botão de logout some no Safari, responsável: ninguém\n",
  "fornecedor.md": "- Contrato renova em 01/12.\n- Reajuste previsto de 8%.\n",
  "rascunho-antigo.md": "- ideias soltas de 2025, já descartadas\n",
};
if (!existsSync(NOTES_FILE)) writeFileSync(NOTES_FILE, JSON.stringify(SEED_NOTES, null, 2));
const loadNotes = (): Record<string, string> => JSON.parse(readFileSync(NOTES_FILE, "utf8"));

const TOOLS: Anthropic.Tool[] = [
  {
    name: "listar_notas",
    description: "Lista os nomes das notas da equipe.",
    strict: true,
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "ler_nota",
    description: "Lê o conteúdo de uma nota pelo nome.",
    strict: true,
    input_schema: { type: "object", properties: { nome: { type: "string" } }, required: ["nome"], additionalProperties: false },
  },
  {
    name: "apagar_nota",
    description: "Apaga uma nota para sempre. Um humano precisa aprovar antes; se ele negar, não tente de novo.",
    strict: true,
    input_schema: { type: "object", properties: { nome: { type: "string" } }, required: ["nome"], additionalProperties: false },
  },
];

// A lista do que precisa de aprovação fica no CÓDIGO, não no prompt.
// O modelo não consegue "decidir" pular a aprovação.
const NEEDS_APPROVAL = new Set(["apagar_nota"]);

function runTool(name: string, input: { nome?: string }): { out: string; error: boolean } {
  const notes = loadNotes();
  if (name === "listar_notas") return { out: Object.keys(notes).join("\n") || "(nenhuma nota)", error: false };
  const note = input.nome ? notes[input.nome] : undefined;
  if (note === undefined) return { out: `Nota "${input.nome}" não existe. Use listar_notas.`, error: true };
  if (name === "ler_nota") return { out: note, error: false };
  if (name === "apagar_nota") {
    delete notes[input.nome!];
    writeFileSync(NOTES_FILE, JSON.stringify(notes, null, 2));
    return { out: `Nota ${input.nome} apagada.`, error: false };
  }
  return { out: `Ferramenta desconhecida: ${name}`, error: true };
}

// =============================================================================
// PARTE 2 — A execução (run) e o que é salvo dela
// =============================================================================
// Tudo que é preciso para continuar depois fica no arquivo runs/<id>.json:
// as mensagens (o histórico que vai para a API) e os eventos (o que a tela mostrou).

type Status = "rodando" | "aguardando_aprovacao" | "concluido" | "cancelado" | "erro" | "interrompido";
type Event = { id: number; tipo: string; dados: unknown };
type Run = {
  id: string;
  pergunta: string;
  status: Status;
  passos: number;
  mensagens: Anthropic.MessageParam[];
  eventos: Event[];
  pendente?: { id: string; nome: string; input: { nome?: string } }; // a ferramenta esperando aprovação
};

const runs = new Map<string, Run>();
const listeners = new Map<string, Set<ServerResponse>>(); // quem está assistindo cada run (SSE)
const controllers = new Map<string, AbortController>(); // para cancelar a chamada em andamento

mkdirSync(RUNS_DIR, { recursive: true });
const save = (run: Run) => writeFileSync(`${RUNS_DIR}/${run.id}.json`, JSON.stringify(run));

// Ao subir: recarrega as execuções. As que estavam "rodando" foram interrompidas
// no meio (o processo morreu). Elas podem ser retomadas.
for (const file of readdirSync(RUNS_DIR)) {
  const run: Run = JSON.parse(readFileSync(`${RUNS_DIR}/${file}`, "utf8"));
  if (run.status === "rodando") {
    run.status = "interrompido";
    run.eventos.push({ id: run.eventos.length + 1, tipo: "status", dados: { status: run.status } });
    save(run);
  }
  runs.set(run.id, run);
}

// Todo evento: vai para a lista (para quem conectar depois) e para quem está assistindo agora.
function emit(run: Run, tipo: string, dados: unknown) {
  const ev = { id: run.eventos.length + 1, tipo, dados };
  run.eventos.push(ev);
  for (const res of listeners.get(run.id) ?? []) writeSse(res, ev);
  // Pedaços de texto são muitos: não salvamos a cada um. Os outros eventos salvam na hora.
  if (tipo !== "texto") save(run);
}

function setStatus(run: Run, status: Status) {
  run.status = status;
  emit(run, "status", { status });
}

// =============================================================================
// PARTE 3 — O loop do agente, retomável
// =============================================================================
// O loop olha a ÚLTIMA mensagem salva para decidir o que fazer. Por isso ele
// pode recomeçar a qualquer momento, depois de uma queda ou de uma aprovação:
//
//   última é do usuário (pergunta ou resultado)  → chamar o modelo
//   última é do modelo, com tool_use             → rodar a ferramenta (ou pedir aprovação)
//   última é do modelo, sem tool_use             → terminou

async function drive(run: Run) {
  const controller = new AbortController();
  controllers.set(run.id, controller);
  try {
    for (;;) {
      const last = run.mensagens.at(-1)!;

      if (last.role === "assistant") {
        const call = (last.content as Anthropic.ContentBlockParam[]).find((b) => b.type === "tool_use");
        if (!call) return setStatus(run, "concluido");
        const input = call.input as { nome?: string };

        if (NEEDS_APPROVAL.has(call.name)) {
          // PARA aqui. Nada fica esperando em memória: o estado vai para o disco,
          // e a execução só continua quando chegar um POST /aprovar (talvez amanhã).
          run.pendente = { id: call.id, nome: call.name, input };
          emit(run, "aprovacao", { nome: call.name, input });
          return setStatus(run, "aguardando_aprovacao");
        }
        const { out, error } = runTool(call.name, input);
        emit(run, "resultado", { nome: call.name, out: out.slice(0, 300), erro: error });
        run.mensagens.push({ role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: out, is_error: error }] });
        save(run);
        continue;
      }

      if (run.passos >= MAX_STEPS) {
        emit(run, "erro", { mensagem: `limite de ${MAX_STEPS} passos` });
        return setStatus(run, "erro");
      }
      run.passos++;

      // Streaming: cada pedaço de texto vira um evento SSE assim que chega.
      const stream = client.messages.stream(
        {
          model: MODEL,
          max_tokens: 16000,
          output_config: { effort: "low" },
          system:
            "Você ajuda a equipe com as notas dela. Use as ferramentas. Responda em português, curto. " +
            "Para apagar uma nota, chame apagar_nota direto: o sistema pede a aprovação do usuário sozinho.",
          tools: TOOLS,
          // Uma ferramenta por vez: a aprovação fica simples (um pedido, uma resposta).
          tool_choice: { type: "auto", disable_parallel_tool_use: true },
          messages: run.mensagens,
        },
        { signal: controller.signal },
      );
      stream.on("text", (delta) => emit(run, "texto", { delta }));
      const msg = await stream.finalMessage();

      // Salva a resposta INTEIRA (inclusive blocos de thinking), como chegou.
      run.mensagens.push({ role: "assistant", content: msg.content });
      for (const b of msg.content) if (b.type === "tool_use") emit(run, "ferramenta", { nome: b.name, input: b.input });
      if (msg.stop_reason === "refusal" || msg.stop_reason === "max_tokens") emit(run, "erro", { mensagem: `parou: ${msg.stop_reason}` });
      save(run);
    }
  } catch (err) {
    if (controller.signal.aborted) return setStatus(run, "cancelado");
    emit(run, "erro", { mensagem: (err as Error).message });
    setStatus(run, "erro");
  } finally {
    controllers.delete(run.id);
  }
}

// =============================================================================
// PARTE 4 — A API HTTP
// =============================================================================
//   POST /api/runs                 { pergunta }  → { id }   começa uma execução
//   GET  /api/runs/:id/events      SSE: repete os eventos já emitidos e segue ao vivo
//   POST /api/runs/:id/aprovar     { aprovado: true|false }
//   POST /api/runs/:id/cancelar
//   POST /api/runs/:id/retomar     continua uma execução interrompida

function writeSse(res: ServerResponse, ev: Event) {
  // Formato SSE: "id", "event" e "data", e uma linha em branco no fim.
  // O navegador guarda o último id e manda de volta (Last-Event-ID) se a conexão cair.
  res.write(`id: ${ev.id}\nevent: ${ev.tipo}\ndata: ${JSON.stringify(ev.dados)}\n\n`);
}

function streamEvents(req: IncomingMessage, res: ServerResponse, run: Run) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  // Reconectou? Manda só o que ele ainda não viu.
  let since = Number(req.headers["last-event-id"] ?? 0);
  // O navegador viu MAIS eventos do que temos? O servidor caiu antes de salvar os
  // últimos pedaços de texto, e os ids vão se repetir. Manda a tela limpar e repete tudo.
  if (since > run.eventos.length) {
    res.write("event: reset\ndata: {}\n\n");
    since = 0;
  }
  for (const ev of run.eventos) if (ev.id > since) writeSse(res, ev);

  const set = listeners.get(run.id) ?? new Set();
  listeners.set(run.id, set);
  set.add(res);
  // Um comentário a cada 15s mantém a conexão aberta em proxies que cortam conexões paradas.
  const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
  req.on("close", () => {
    clearInterval(ping);
    set.delete(res);
  });
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const [, api, runsPath, id, action] = url.pathname.split("/");

  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(PAGE);
  }
  if (api !== "api" || runsPath !== "runs") return json(res, 404, { erro: "não encontrado" });

  if (req.method === "POST" && !id) {
    const { pergunta } = await readJson(req);
    if (typeof pergunta !== "string" || !pergunta.trim()) return json(res, 400, { erro: "pergunta vazia" });
    const run: Run = { id: randomUUID(), pergunta, status: "rodando", passos: 0, mensagens: [{ role: "user", content: pergunta }], eventos: [] };
    runs.set(run.id, run);
    save(run);
    void drive(run); // não espera: a resposta HTTP volta na hora, o progresso vem pelo SSE
    return json(res, 201, { id: run.id });
  }

  const run = id ? runs.get(id) : undefined;
  if (!run) return json(res, 404, { erro: "execução não encontrada" });

  if (req.method === "GET" && !action) return json(res, 200, { id: run.id, pergunta: run.pergunta, status: run.status });
  if (req.method === "GET" && action === "events") return streamEvents(req, res, run);

  if (req.method === "POST" && action === "aprovar") {
    if (run.status !== "aguardando_aprovacao" || !run.pendente) return json(res, 409, { erro: `status é ${run.status}` });
    const { aprovado } = await readJson(req);
    const p = run.pendente;
    // Negar também é uma resposta: o modelo recebe o "não" e explica o que não foi feito.
    const { out, error } =
      aprovado === true ? runTool(p.nome, p.input) : { out: "O usuário NEGOU esta ação. Não tente de novo; diga o que não foi feito.", error: true };
    emit(run, "resultado", { nome: p.nome, out, erro: error, aprovado: aprovado === true });
    run.mensagens.push({ role: "user", content: [{ type: "tool_result", tool_use_id: p.id, content: out, is_error: error }] });
    run.pendente = undefined;
    setStatus(run, "rodando");
    void drive(run);
    return json(res, 200, { ok: true });
  }

  if (req.method === "POST" && action === "cancelar") {
    const controller = controllers.get(run.id);
    if (controller) controller.abort(); // o drive() percebe e marca como cancelado
    else if (run.status === "aguardando_aprovacao" || run.status === "interrompido") setStatus(run, "cancelado");
    else return json(res, 409, { erro: `status é ${run.status}` });
    return json(res, 200, { ok: true });
  }

  if (req.method === "POST" && action === "retomar") {
    if (run.status !== "interrompido") return json(res, 409, { erro: `status é ${run.status}` });
    setStatus(run, "rodando");
    void drive(run);
    return json(res, 200, { ok: true });
  }

  json(res, 404, { erro: "não encontrado" });
});

server.listen(PORT, "127.0.0.1", () => console.log(`abra http://localhost:${PORT}  (${runs.size} execuções salvas em ${RUNS_DIR}/)`));

// =============================================================================
// PARTE 5 — A página
// =============================================================================
// HTML e JS puros. O id da execução fica no endereço (#id): recarregar a página
// reconecta na mesma execução e o servidor repete todos os eventos.

const PAGE = /* html */ `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Notas da equipe</title>
<style>
  :root { color-scheme: light dark; --borda: #8884; --fraco: #888; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; }
  form { display: flex; gap: .5rem; } input { flex: 1; padding: .5rem; font: inherit; }
  button { padding: .5rem .9rem; font: inherit; cursor: pointer; }
  #status { color: var(--fraco); margin: 1rem 0 .5rem; font-size: .9rem; }
  #saida { border: 1px solid var(--borda); border-radius: 8px; padding: 1rem; min-height: 6rem; white-space: pre-wrap; }
  .ferramenta { color: var(--fraco); font: .85rem ui-monospace, monospace; }
  .aprovacao { border: 2px solid #d90; border-radius: 8px; padding: .75rem; margin: .5rem 0; white-space: normal; }
  .acoes { display: flex; gap: .5rem; margin-top: .75rem; }
</style></head>
<body>
<h1>Notas da equipe</h1>
<form id="form"><input id="pergunta" placeholder="ex.: apague a nota rascunho-antigo.md" autocomplete="off"><button>Perguntar</button></form>
<div id="status"></div>
<div id="saida"></div>
<div class="acoes"><button id="cancelar" hidden>Cancelar</button><button id="retomar" hidden>Retomar</button></div>
<script>
const $ = (id) => document.getElementById(id);
const FINAIS = ["concluido", "cancelado", "erro"];
let es, runId;

function add(cls, text) {
  const el = document.createElement("div");
  if (cls) el.className = cls;
  el.textContent = text;
  $("saida").append(el);
  return el;
}

function setStatus(s) {
  $("status").textContent = "status: " + s;
  $("cancelar").hidden = FINAIS.includes(s);
  $("retomar").hidden = s !== "interrompido";
  if (FINAIS.includes(s) && es) es.close(); // sem isso o EventSource reconecta para sempre
}

function connect(id) {
  runId = id;
  location.hash = id;
  $("saida").textContent = "";
  if (es) es.close();
  es = new EventSource("/api/runs/" + id + "/events");
  let texto = null; // o bloco onde os pedaços de texto vão sendo colados
  es.addEventListener("reset", () => { $("saida").textContent = ""; texto = null; });
  es.addEventListener("texto", (e) => { texto ??= add("", ""); texto.textContent += JSON.parse(e.data).delta; });
  es.addEventListener("ferramenta", (e) => { const d = JSON.parse(e.data); add("ferramenta", "→ " + d.nome + "(" + JSON.stringify(d.input) + ")"); texto = null; });
  es.addEventListener("resultado", (e) => {
    const d = JSON.parse(e.data);
    if ("aprovado" in d) document.querySelectorAll(".aprovacao .acoes").forEach((n) => n.remove()); // já respondida
    add("ferramenta", "← " + (d.aprovado === false ? "negado pelo usuário" : d.out.split("\\n")[0]));
  });
  es.addEventListener("erro", (e) => add("ferramenta", "erro: " + JSON.parse(e.data).mensagem));
  es.addEventListener("status", (e) => setStatus(JSON.parse(e.data).status));
  es.addEventListener("aprovacao", (e) => {
    const d = JSON.parse(e.data);
    const box = add("aprovacao", "O agente quer executar " + d.nome + "(" + JSON.stringify(d.input) + "). Aprovar?");
    const acoes = document.createElement("div");
    acoes.className = "acoes";
    for (const [label, ok] of [["Aprovar", true], ["Negar", false]]) {
      const b = document.createElement("button");
      b.textContent = label;
      b.onclick = async () => {
        const r = await fetch("/api/runs/" + id + "/aprovar", { method: "POST", body: JSON.stringify({ aprovado: ok }) });
        if (r.ok) acoes.remove();
      };
      acoes.append(b);
    }
    box.append(acoes);
  });
}

$("form").onsubmit = async (e) => {
  e.preventDefault();
  const pergunta = $("pergunta").value.trim();
  if (!pergunta) return;
  const r = await fetch("/api/runs", { method: "POST", body: JSON.stringify({ pergunta }) });
  const { id } = await r.json();
  $("pergunta").value = "";
  connect(id);
};
$("cancelar").onclick = () => fetch("/api/runs/" + runId + "/cancelar", { method: "POST" });
$("retomar").onclick = async () => { await fetch("/api/runs/" + runId + "/retomar", { method: "POST" }); connect(runId); };
if (location.hash.length > 1) connect(location.hash.slice(1));
</script>
</body></html>`;
