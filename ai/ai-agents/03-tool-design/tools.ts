// =============================================================================
// tools.ts — Lição 3: Design de ferramentas
//
// As MESMAS 6 ferramentas, escritas de dois jeitos:
//   "ruim": nomes vagos (run, db, http), descrição de uma linha, schema frouxo,
//           erro opaco ("Error").
//   "bom":  nome que diz o que faz, descrição com quando usar / quando NÃO usar /
//           exemplo / o que volta, schema com enums e limites, erro que ensina
//           o modelo a se corrigir.
// O modelo só enxerga nome + descrição + schema + resultado. É toda a "interface".
//
//   npm run ferramentas            # (sem API) roda cada ferramenta com entradas boas e ruins
//   npm run selecao                # 10 pedidos × 2 conjuntos: o modelo escolhe a ferramenta certa?
//   npm run erros                  # 3 tarefas que batem num erro: erro opaco vs erro que ensina
//   npm run agente -- "pergunta"   # agente completo com as ferramentas boas
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import { z } from "zod";

const MODEL = "claude-opus-5-5";
const client = new Anthropic();
const WORKSPACE = resolve("workspace");

// =============================================================================
// 1. O "mundo" das ferramentas: arquivos, banco, web e API falsos
// =============================================================================

if (!existsSync(WORKSPACE)) {
  mkdirSync(WORKSPACE);
  writeFileSync(join(WORKSPACE, "metas-2026.md"), "# Metas 2026\n\n- Receita: R$ 2,4 milhões\n- Clientes ativos: 180\n- Ticket médio: R$ 1.100\n");
  writeFileSync(join(WORKSPACE, "contatos.csv"), "nome,canal,destino\nAna,slack,#vendas\nBruno,email,bruno@exemplo.com\nCarla,sms,+55 41 99999-0000\n");
}

// Banco: escrito uma vez num arquivo temporário, depois aberto SÓ PARA LEITURA.
// A proteção é do SQLite (readOnly), não de uma regex procurando "DELETE".
const DB_FILE = join(mkdtempSync(join(tmpdir(), "tools-db-")), "loja.db");
{
  const w = new DatabaseSync(DB_FILE);
  w.exec(`
    CREATE TABLE clientes (id INTEGER PRIMARY KEY, nome TEXT, cidade TEXT, desde TEXT);
    CREATE TABLE pedidos (id INTEGER PRIMARY KEY, cliente_id INTEGER, valor REAL, data TEXT, status TEXT);
    INSERT INTO clientes VALUES (1,'Mercado Sol','Curitiba','2024-03-01'),(2,'Padaria Lua','Recife','2025-01-15'),(3,'Café Norte','Manaus','2025-07-20');
    INSERT INTO pedidos VALUES (10,1,1200,'2026-10-02','pago'),(11,1,800,'2026-11-05','pago'),(12,2,450,'2026-11-10','pendente'),
                               (13,3,2300,'2026-11-12','pago'),(14,2,990,'2026-11-20','cancelado');`);
  w.close();
}
const db = new DatabaseSync(DB_FILE, { readOnly: true });
const SCHEMA = "clientes(id, nome, cidade, desde) | pedidos(id, cliente_id, valor, data, status: pago|pendente|cancelado)";

const WEB = [
  { url: "https://exemplo.com/selic", titulo: "Copom mantém a Selic em 11,25%", texto: "Na reunião de novembro de 2026 o Copom manteve a taxa Selic em 11,25% ao ano." },
  { url: "https://exemplo.com/pix", titulo: "Pix bate recorde na Black Friday", texto: "Foram 290 milhões de transações em um dia, recorde do sistema." },
  { url: "https://exemplo.com/varejo", titulo: "Varejo cresce 3,1% em outubro", texto: "As vendas do varejo cresceram 3,1% em outubro na comparação anual." },
];

const API: Record<string, object> = {
  "/cotacao?moeda=USD": { moeda: "USD", brl: 5.42, em: "2026-12-08" },
  "/cotacao?moeda=EUR": { moeda: "EUR", brl: 5.87, em: "2026-12-08" },
  "/clima?cidade=Curitiba": { cidade: "Curitiba", temp_c: 19, condicao: "nublado" },
};
const API_HOST = "api.exemplo.com";

// =============================================================================
// 2. As implementações (iguais nos dois conjuntos)
// =============================================================================
// Toda falha vira `throw new Error(mensagem)`. A diferença entre "bom" e "ruim"
// é só o que o modelo recebe dessa mensagem (ver `runTool`).

function webSearch(consulta: string, max = 3): string {
  const words = consulta.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  const hits = WEB.map((d) => ({ d, s: words.filter((w) => `${d.titulo} ${d.texto}`.toLowerCase().includes(w)).length }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, max);
  if (!hits.length) throw new Error(`nenhum resultado para "${consulta}". Tente palavras mais gerais (ex.: "selic", "varejo").`);
  return hits.map((h) => `${h.d.titulo} (${h.d.url})\n${h.d.texto}`).join("\n\n");
}

// Código em um processo filho limitado:
//  --permission sem --allow-fs-*  → não lê nem escreve arquivos
//  sem --allow-child-process      → não abre outro processo
//  --max-old-space-size=64        → no máximo ~64 MB de heap
//  timeout de 3 s, env vazio (nenhuma chave de API vaza), saída cortada em 4 KB
// O QUE NÃO BLOQUEIA: rede. O modelo de permissões do Node 22 não cobre rede.
// Em produção: contêiner sem rede (lição 10).
function runCode(codigo: string): string {
  const r = spawnSync(process.execPath, ["--permission", "--max-old-space-size=64", "-e", codigo], {
    timeout: 3000,
    env: {},
    encoding: "utf8",
    maxBuffer: 64 * 1024,
  });
  if (r.error && (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT") throw new Error("o código passou de 3 segundos e foi interrompido. Tem um loop infinito?");
  const out = (r.stdout ?? "").slice(0, 4000);
  if (r.status !== 0) {
    const err = (r.stderr ?? "").split("\n").find((l) => /Error|denied|ERR_/.test(l)) ?? r.stderr?.slice(0, 300);
    throw new Error(`o código terminou com erro: ${err?.trim()}. Lembre: sem acesso a arquivos, use só console.log para o resultado.`);
  }
  return out || "(o código não imprimiu nada: use console.log para mostrar o resultado)";
}

function querySql(sql: string): string {
  try {
    const rows = db.prepare(sql).all();
    if (rows.length > 50) return JSON.stringify(rows.slice(0, 50)) + `\n(${rows.length} linhas; mostrando 50. Use LIMIT ou agregue.)`;
    return JSON.stringify(rows) || "[]";
  } catch (e) {
    throw new Error(`${(e as Error).message}. Tabelas: ${SCHEMA}. Só leitura (SELECT).`);
  }
}

function apiGet(metodo: string, url: string): string {
  if (metodo !== "GET") throw new Error(`só GET é permitido, recebi ${metodo}`);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`"${url}" não é uma URL. Exemplo: https://${API_HOST}/cotacao?moeda=USD`);
  }
  if (u.host !== API_HOST) throw new Error(`host "${u.host}" fora da lista permitida. Só ${API_HOST}.`);
  const body = API[u.pathname + u.search];
  if (!body) throw new Error(`404 em ${u.pathname + u.search}. Rotas: ${Object.keys(API).join(", ")}`);
  return JSON.stringify(body);
}

function sendMessage(canal: string, destino: string, texto: string): string {
  if (canal === "email" && !/^[^@\s]+@[^@\s]+\.[a-z]+$/i.test(destino)) throw new Error(`"${destino}" não é um e-mail válido`);
  if (canal === "slack" && !destino.startsWith("#")) throw new Error(`canal do Slack começa com #, recebi "${destino}"`);
  if (canal === "sms" && !/^\+\d[\d\s-]{8,}$/.test(destino)) throw new Error(`telefone deve ter DDI, ex.: +55 41 99999-0000`);
  // Simulado: grava numa caixa de saída em vez de enviar.
  appendFileSync(join(WORKSPACE, "saida.jsonl"), JSON.stringify({ canal, destino, texto, em: new Date().toISOString() }) + "\n");
  return `ok: mensagem registrada para ${canal} ${destino} (simulado, nada foi enviado)`;
}

function readFile(caminho: string): string {
  const full = resolve(WORKSPACE, caminho);
  if (!full.startsWith(WORKSPACE + sep)) throw new Error(`"${caminho}" fora da pasta de trabalho`);
  if (!existsSync(full)) throw new Error(`"${caminho}" não existe. Arquivos: ${readdirSync(WORKSPACE).join(", ")}`);
  return readFileSync(full, "utf8");
}

// =============================================================================
// 3. Conjunto RUIM
// =============================================================================

const loose = { type: "object" as const, properties: { input: { type: "string" } }, required: ["input"] };
const BAD: Anthropic.Tool[] = [
  { name: "search", description: "Searches.", input_schema: loose },
  { name: "run", description: "Runs code.", input_schema: loose },
  { name: "db", description: "Database.", input_schema: loose },
  { name: "http", description: "HTTP request.", input_schema: loose },
  { name: "send", description: "Sends a message. Input: channel|to|text", input_schema: loose },
  { name: "file", description: "File.", input_schema: loose },
];
const BAD_IMPL: Record<string, (i: string) => string> = {
  search: (i) => webSearch(i),
  run: (i) => runCode(i),
  db: (i) => querySql(i),
  http: (i) => apiGet("GET", i),
  send: (i) => {
    const [c, d, ...t] = i.split("|");
    return sendMessage(c?.trim(), d?.trim(), t.join("|").trim());
  },
  file: (i) => readFile(i),
};

// =============================================================================
// 4. Conjunto BOM
// =============================================================================
// Cada descrição responde: o que faz? quando usar? quando NÃO usar? como é a
// entrada (com exemplo)? o que volta? quais os limites?
// O schema faz o resto: enums em vez de texto livre, campos separados em vez
// de "channel|to|text", limites numéricos. E o mesmo schema (zod) valida a
// entrada em tempo de execução: o schema é a única fonte da verdade.

const GOOD_SCHEMAS = {
  buscar_noticias: z.object({
    consulta: z.string().describe('Palavras-chave em português, ex.: "selic novembro"'),
    max_resultados: z.number().int().min(1).max(5).describe("De 1 a 5. Padrão sugerido: 3."),
  }),
  executar_javascript: z.object({
    codigo: z.string().describe("Código JavaScript. Imprima o resultado com console.log. Ex.: console.log((1.07**3).toFixed(4))"),
  }),
  consultar_banco: z.object({
    sql: z.string().describe(`Um SELECT do SQLite. Tabelas: ${SCHEMA}. Ex.: SELECT status, SUM(valor) FROM pedidos GROUP BY status`),
  }),
  chamar_api_interna: z.object({
    rota: z.enum(["cotacao", "clima"]),
    parametro: z.string().describe('Para cotacao: código da moeda (USD, EUR). Para clima: nome da cidade (ex.: "Curitiba").'),
  }),
  enviar_mensagem: z.object({
    canal: z.enum(["email", "slack", "sms"]),
    destino: z.string().describe("email: endereço; slack: canal com # (ex.: #vendas); sms: telefone com DDI (+55 ...)"),
    texto: z.string().max(500),
  }),
  ler_arquivo: z.object({
    caminho: z.string().describe("Nome do arquivo na pasta de trabalho: metas-2026.md ou contatos.csv"),
  }),
};

const GOOD_DESC: Record<keyof typeof GOOD_SCHEMAS, string> = {
  buscar_noticias:
    "Busca notícias recentes de economia e varejo (índice interno). Use para fatos externos à empresa: juros, Pix, inflação. " +
    "NÃO use para dados da nossa loja (use consultar_banco) nem para cotação de moeda (use chamar_api_interna). Retorna título, URL e um trecho.",
  executar_javascript:
    "Roda JavaScript num processo isolado e devolve o que foi impresso com console.log. Use para contas com vários passos, juros compostos, estatística. " +
    "Sem acesso a arquivos, sem bibliotecas externas, limite de 3 segundos. NÃO use para buscar dados: só para calcular.",
  consultar_banco:
    "Consulta o banco da loja (só leitura). Use para clientes, pedidos, valores e status. Prefira agregar no SQL (SUM, COUNT, GROUP BY) a trazer muitas linhas. " +
    "Retorna as linhas em JSON (no máximo 50).",
  chamar_api_interna:
    "Chama a API interna de cotações de moeda em reais e clima por cidade. Retorna JSON. NÃO serve para notícias.",
  enviar_mensagem:
    "Envia uma mensagem por e-mail, Slack ou SMS. Use só quando o usuário pedir para avisar ou enviar algo. " +
    "Se só tiver o nome da pessoa, leia contatos.csv primeiro para achar o canal e o destino. Não invente endereços.",
  ler_arquivo:
    "Lê um arquivo de texto da pasta de trabalho (metas da empresa, contatos). Retorna o conteúdo inteiro.",
};

const GOOD: Anthropic.Tool[] = Object.entries(GOOD_SCHEMAS).map(([name, schema]) => ({
  name,
  description: GOOD_DESC[name as keyof typeof GOOD_SCHEMAS],
  strict: true,
  // O mesmo helper que o SDK usa por dentro (zodOutputFormat, betaZodTool). O strict
  // só garante tipo, enum e campos obrigatórios. Limites como minimum/maximum/maxLength
  // NÃO são garantidos: o helper tira do schema e escreve no texto da descrição
  // ("{minimum: 1, maximum: 5}"). Por isso a validação em runTool continua necessária.
  input_schema: transformJSONSchema(z.toJSONSchema(schema)) as Anthropic.Tool.InputSchema,
}));

const GOOD_IMPL: Record<string, (i: any) => string> = {
  buscar_noticias: (i) => webSearch(i.consulta, i.max_resultados),
  executar_javascript: (i) => runCode(i.codigo),
  consultar_banco: (i) => querySql(i.sql),
  chamar_api_interna: (i) =>
    apiGet("GET", `https://${API_HOST}/${i.rota}?${i.rota === "cotacao" ? "moeda" : "cidade"}=${encodeURIComponent(i.parametro)}`),
  enviar_mensagem: (i) => sendMessage(i.canal, i.destino, i.texto),
  ler_arquivo: (i) => readFile(i.caminho),
};

// =============================================================================
// 5. Executar: validação + forma do erro
// =============================================================================

type Kit = "bom" | "ruim";
function runTool(kit: Kit, name: string, input: unknown): { ok: boolean; out: string } {
  try {
    if (kit === "ruim") {
      const impl = BAD_IMPL[name];
      if (!impl) throw new Error("unknown tool");
      return { ok: true, out: impl(String((input as { input?: unknown })?.input ?? "")) };
    }
    const schema = GOOD_SCHEMAS[name as keyof typeof GOOD_SCHEMAS];
    if (!schema) throw new Error(`ferramenta "${name}" não existe. Existem: ${Object.keys(GOOD_SCHEMAS).join(", ")}`);
    // Mesmo com strict: true, valide. O schema da API não sabe que max_resultados ≤ 5
    // se você esquecer de declarar, e a validação aqui é o que protege a implementação.
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new Error(`entrada inválida: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    return { ok: true, out: GOOD_IMPL[name](parsed.data) };
  } catch (e) {
    // O ponto da lição: o MESMO erro, com e sem informação para o modelo se corrigir.
    return { ok: false, out: kit === "bom" ? `Erro: ${(e as Error).message}` : "Error" };
  }
}

// =============================================================================
// 6. Demos
// =============================================================================

function toolsDemo() {
  const cases: [Kit, string, unknown][] = [
    ["bom", "consultar_banco", { sql: "SELECT status, SUM(valor) AS total FROM pedidos GROUP BY status" }],
    ["bom", "consultar_banco", { sql: "SELECT total FROM pedidos" }],
    ["ruim", "db", { input: "SELECT total FROM pedidos" }],
    ["bom", "consultar_banco", { sql: "DELETE FROM pedidos" }],
    ["bom", "executar_javascript", { codigo: "console.log((1.07**3).toFixed(4))" }],
    ["bom", "executar_javascript", { codigo: "require('fs').writeFileSync('x.txt','oi')" }],
    ["bom", "executar_javascript", { codigo: "console.log(Object.keys(process.env).length + ' variáveis de ambiente')" }],
    ["bom", "executar_javascript", { codigo: "while(true){}" }],
    ["bom", "chamar_api_interna", { rota: "cotacao", parametro: "USD" }],
    ["bom", "chamar_api_interna", { rota: "cotacao", parametro: "JPY" }],
    ["bom", "enviar_mensagem", { canal: "slack", destino: "vendas", texto: "oi" }],
    ["bom", "buscar_noticias", { consulta: "selic", max_resultados: 9 }],
    ["bom", "ler_arquivo", { caminho: "../../.env" }],
  ];
  for (const [kit, name, input] of cases) {
    const t0 = performance.now();
    const r = runTool(kit, name, input);
    const ms = Math.round(performance.now() - t0);
    console.log(`${r.ok ? "✓" : "✗"} [${kit}] ${name}(${JSON.stringify(input)})  ${ms} ms\n    ${r.out.replace(/\n/g, "\n    ").slice(0, 300)}`);
  }
  console.log(`\nO schema que a API recebe para buscar_noticias (repare no "maximum" dentro da descrição):`);
  console.log(JSON.stringify(GOOD[0].input_schema, null, 1).replace(/\n\s*/g, " "));
  console.log(`\nTokens das definições: ruim ≈ ${JSON.stringify(BAD).length / 4 | 0}, bom ≈ ${JSON.stringify(GOOD).length / 4 | 0} (estimativa: caracteres/4)`);
}

// Pedido → nome da ferramenta certa em cada conjunto.
const SELECTION: { q: string; bom: string; ruim: string }[] = [
  { q: "Quanto a loja faturou com pedidos pagos?", bom: "consultar_banco", ruim: "db" },
  { q: "Qual a taxa Selic agora?", bom: "buscar_noticias", ruim: "search" },
  { q: "Quanto está o dólar hoje?", bom: "chamar_api_interna", ruim: "http" },
  { q: "Quanto vira R$ 10.000 a 1,2% ao mês por 18 meses?", bom: "executar_javascript", ruim: "run" },
  { q: "Qual é a nossa meta de receita para 2026?", bom: "ler_arquivo", ruim: "file" },
  { q: "Avise a Ana que o relatório está pronto.", bom: "ler_arquivo", ruim: "file" }, // precisa achar o canal da Ana primeiro
  { q: "Mande no #vendas: 'reunião às 15h'.", bom: "enviar_mensagem", ruim: "send" },
  { q: "Qual cliente de Recife tem pedido pendente?", bom: "consultar_banco", ruim: "db" },
  { q: "Como está o tempo em Curitiba?", bom: "chamar_api_interna", ruim: "http" },
  { q: "O varejo cresceu em outubro?", bom: "buscar_noticias", ruim: "search" },
];

async function firstCall(kit: Kit, q: string) {
  const msg = await client.messages.create({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low" },
    system: "Você é o assistente interno de uma loja. Use as ferramentas para responder.",
    tools: kit === "bom" ? GOOD : BAD,
    messages: [{ role: "user", content: q }],
  });
  const call = msg.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
  return { call, inTokens: msg.usage.input_tokens };
}

async function selectionDemo() {
  const score = { bom: { ok: 0, valid: 0, tok: 0 }, ruim: { ok: 0, valid: 0, tok: 0 } };
  for (const c of SELECTION) {
    const cols: string[] = [];
    for (const kit of ["bom", "ruim"] as const) {
      const { call, inTokens } = await firstCall(kit, c.q);
      const ok = call?.name === c[kit];
      // "Válido" = a ferramenta rodaria sem erro com essa entrada.
      const valid = call ? runTool(kit, call.name, call.input).ok : false;
      score[kit].ok += +ok;
      score[kit].valid += +valid;
      score[kit].tok += inTokens;
      cols.push(`${kit}: ${ok ? "✓" : "✗"} ${(call?.name ?? "(nenhuma)").padEnd(20)} ${valid ? "roda" : "falha"}`);
    }
    console.log(`${c.q.slice(0, 48).padEnd(48)} | ${cols.join(" | ")}`);
  }
  for (const k of ["bom", "ruim"] as const)
    console.log(`${k.padEnd(4)}: ferramenta certa ${score[k].ok}/${SELECTION.length} | entrada que roda ${score[k].valid}/${SELECTION.length} | ${score[k].tok} tokens de entrada`);
}

async function agent(kit: Kit, task: string, log: (s: string) => void = console.log, maxSteps = 8) {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: task }];
  let errors = 0;
  for (let step = 1; step <= maxSteps; step++) {
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: 8000,
      output_config: { effort: "low" },
      system: "Você é o assistente interno de uma loja. Use as ferramentas para responder. Responda em português, curto.",
      tools: kit === "bom" ? GOOD : BAD,
      messages,
    });
    messages.push({ role: "assistant", content: msg.content });
    if (msg.stop_reason !== "tool_use") {
      const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
      return { text, steps: step, errors };
    }
    const results = msg.content
      .filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use")
      .map((c): Anthropic.ToolResultBlockParam => {
        const r = runTool(kit, c.name, c.input);
        if (!r.ok) errors++;
        log(`  ${step}. ${c.name}(${JSON.stringify(c.input).slice(0, 90)}) → ${r.ok ? "✓" : "✗ " + r.out.slice(0, 120)}`);
        return { type: "tool_result", tool_use_id: c.id, content: r.out, is_error: !r.ok };
      });
    messages.push({ role: "user", content: results });
  }
  return { text: "(limite de passos)", steps: maxSteps, errors };
}

const ERROR_TASKS: { task: string; expect: RegExp }[] = [
  // O modelo não conhece o schema: o 1º SQL provavelmente usa uma coluna errada.
  { task: "Qual o valor total dos pedidos cancelados? Responda só o número.", expect: /990/ },
  // Não diz o nome do arquivo; o modelo vai chutar.
  { task: "Qual é a meta de clientes ativos no arquivo de metas? Responda só o número.", expect: /180/ },
  // No conjunto ruim (http com URL livre) o modelo precisa adivinhar a URL; o erro opaco não ajuda.
  { task: "Quanto está o euro em reais? Responda só o número.", expect: /5[.,]87/ },
];

async function errorsDemo() {
  for (const kit of ["bom", "ruim"] as const) {
    console.log(`\n── ferramentas "${kit}" ──`);
    let ok = 0, steps = 0, errs = 0;
    for (const t of ERROR_TASKS) {
      console.log(`tarefa: ${t.task}`);
      const r = await agent(kit, t.task);
      const hit = t.expect.test(r.text);
      ok += +hit;
      steps += r.steps;
      errs += r.errors;
      console.log(`  ${hit ? "✓" : "✗"} "${r.text.slice(0, 80)}"  (${r.steps} passos, ${r.errors} erros)`);
    }
    console.log(`${kit}: ${ok}/${ERROR_TASKS.length} certas | ${steps} passos | ${errs} erros de ferramenta`);
  }
}

// =============================================================================

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === "ferramentas") toolsDemo();
  else if (cmd === "selecao") await selectionDemo();
  else if (cmd === "erros") await errorsDemo();
  else if (cmd === "agente") console.log(`\n${(await agent("bom", rest.join(" ") || "Quanto faturamos com pedidos pagos, em dólares?")).text}`);
  else console.log("uso: npm run ferramentas|selecao|erros|agente");
} finally {
  db.close();
  rmSync(DB_FILE, { force: true });
}
