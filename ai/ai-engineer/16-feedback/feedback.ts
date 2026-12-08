// =============================================================================
// feedback.ts — Tópico 16: O ciclo de feedback em produção
//
// O tópico 8 testou o app ANTES de ir para produção, com um eval set escrito à
// mão. Só que os usuários perguntam coisas que você não previu. Este arquivo
// fecha o ciclo:
//
//   release versionada → tráfego (traces + 👍/👎) → eval online (juiz numa amostra)
//     → curadoria (casos ruins viram casos do eval set) → nova release
//     → eval offline + shadow → ativar (com gate) ─┐
//          ▲                                       │
//          └───────────────────────────────────────┘
//
//   npm run trafego                    # simula usuários reais usando a release ativa
//   npm run painel                     # 👍, juiz, custo e latência por release (sem API)
//   npm run online                     # juiz numa amostra dos traces ainda não avaliados
//   npm run curar                      # traces ruins → candidatos.jsonl (um humano revisa)
//   npm run curar -- --promover        # candidatos aprovados → eval-set.json
//   npm run eval -- suporte@3          # eval offline de uma release
//   npm run shadow -- suporte@3        # a candidata responde o tráfego real, sem mostrar a ninguém
//   npm run ativar -- suporte@3        # troca a release ativa, se passar no gate
//   npm run ativar -- suporte@1 --forcar   # rollback: sem gate, na hora
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";

const RELEASES_FILE = "releases.json";
const EVAL_FILE = "eval-set.json";
const TRACES = "traces.jsonl";
const FEEDBACK = "feedback.jsonl";
const JUDGED = "juiz.jsonl";
const CANDIDATES = "candidatos.jsonl";
const RESULTS_DIR = "resultados";
const JUDGE_MODEL = "claude-opus-5-5";

// US$ por 1 milhão de tokens (nov/2026).
const PRICES: Record<string, { in: number; out: number }> = {
  "claude-opus-5-5": { in: 4, out: 20 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
};
const cost = (model: string, u: Anthropic.Usage) => (u.input_tokens * PRICES[model].in + u.output_tokens * PRICES[model].out) / 1_000_000;
const usd = (n: number) => `US$ ${n.toFixed(5)}`;
const text = (m: Anthropic.Message) => m.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();

// Arquivos .jsonl: uma linha por registro. Fácil de anexar, de filtrar com jq e de ler.
const readJsonl = <T>(file: string): T[] =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : [];
const append = (file: string, obj: unknown) => appendFileSync(file, JSON.stringify(obj) + "\n");

const client = new Anthropic();

// =============================================================================
// PARTE 1 — A política da loja e as releases
// =============================================================================
// A POLÍTICA é a fonte da verdade (o documento oficial). O prompt de cada release
// inclui as seções que o autor do prompt lembrou de colocar. A suporte@1 esqueceu
// uma: o direito de arrependimento. O eval set original também não testava isso.

const POLICY: Record<string, string> = {
  troca: "Troca: até 30 dias após o recebimento, com o produto sem uso e com a etiqueta.",
  arrependimento:
    "Arrependimento (compras pelo site): até 7 dias após o recebimento, por qualquer motivo. " +
    "O reembolso é total, incluindo o frete pago.",
  frete: "Frete grátis acima de R$ 299 para Sul e Sudeste, e acima de R$ 399 para as demais regiões.",
  pix: "Pagamento no Pix tem 5% de desconto.",
  reembolso: "Prazo do reembolso: no Pix, até 5 dias úteis; no cartão, aparece em até 2 faturas.",
  garantia: "Defeito: garantia de 90 dias. Envie fotos pelo site em Meus Pedidos > Defeito.",
  entrega: "Entregamos só no Brasil.",
};
const fullPolicy = Object.values(POLICY).join("\n");

type Release = { modelo: string; effort: "low" | "medium" | "high"; secoes: string[]; nota: string };
type Registry = { ativa: string; historico: { release: string; quando: string }[]; releases: Record<string, Release> };

// O registro de releases fica num ARQUIVO, versionado no git. Prompt, modelo e
// effort mudam juntos e ganham um nome. Todo trace guarda esse nome.
const loadRegistry = () => JSON.parse(readFileSync(RELEASES_FILE, "utf8")) as Registry;

function systemPrompt(r: Release) {
  return (
    "Você é o assistente de atendimento da Loja Exemplo. Responda em português, em até 3 frases, só com base na política abaixo. " +
    "Se a política não cobrir a pergunta, diga que vai encaminhar para um atendente humano. Não invente prazos nem valores.\n\n" +
    `<politica>\n${r.secoes.map((s) => POLICY[s]).join("\n")}\n</politica>`
  );
}

async function respond(name: string, question: string) {
  const r = loadRegistry().releases[name];
  if (!r) throw new Error(`release não existe: ${name}`);
  const t0 = performance.now();
  const msg = await client.messages.create({
    model: r.modelo,
    max_tokens: 4000,
    output_config: { effort: r.effort },
    system: systemPrompt(r),
    messages: [{ role: "user", content: question }],
  });
  return { resposta: text(msg), ms: Math.round(performance.now() - t0), usd: cost(r.modelo, msg.usage), in: msg.usage.input_tokens, out: msg.usage.output_tokens };
}

// =============================================================================
// PARTE 2 — Produção: traces e feedback dos usuários
// =============================================================================

type Trace = { id: string; quando: string; release: string; modelo: string; pergunta: string; resposta: string; ms: number; usd: number };
type Feedback = { trace_id: string; nota: 1 | -1 };

// Perguntas como os usuários fazem de verdade. O campo `satisfeito_se` NÃO é
// visto pelo app: só simula se o usuário ficou satisfeito com a resposta.
const TRAFFIC: { pergunta: string; satisfeito_se: string[] }[] = [
  { pergunta: "Comprei uma camiseta há 20 dias e não serviu. Ainda posso trocar?", satisfeito_se: ["30 dias"] },
  { pergunta: "quanto de desconto no pix?", satisfeito_se: ["5%"] },
  { pergunta: "Moro em Manaus, a partir de quanto o frete é grátis?", satisfeito_se: ["399"] },
  { pergunta: "Desisti da compra que chegou ontem, vocês devolvem o frete também?", satisfeito_se: ["7 dias", "inclui", "incluindo"] },
  { pergunta: "Me arrependi da compra pelo site, tenho quantos dias pra devolver?", satisfeito_se: ["7 dias"] },
  { pergunta: "O reembolso no cartão demora quanto?", satisfeito_se: ["fatura"] },
  { pergunta: "Meu fone parou de funcionar depois de 2 meses, e agora?", satisfeito_se: ["90 dias", "garantia"] },
  { pergunta: "Vocês entregam em Portugal?", satisfeito_se: ["Brasil"] },
  { pergunta: "Moro em Curitiba e a compra deu R$ 320, pago frete?", satisfeito_se: ["grátis", "gratuito"] },
  { pergunta: "recebi hoje e não quero mais. o frete volta?", satisfeito_se: ["7 dias", "inclui", "incluindo"] },
  { pergunta: "Tirei a etiqueta da blusa, ainda dá pra trocar?", satisfeito_se: ["etiqueta"] },
  { pergunta: "Pix reembolsa em quanto tempo?", satisfeito_se: ["5 dias úteis"] },
];

async function trafficDemo() {
  const { ativa } = loadRegistry();
  console.log(`release ativa: ${ativa} | ${TRAFFIC.length} perguntas de usuários\n`);
  const rows = await Promise.all(
    TRAFFIC.map(async (t, i) => {
      const r = await respond(ativa, t.pergunta);
      const trace: Trace = { id: randomUUID().slice(0, 8), quando: new Date().toISOString(), release: ativa, modelo: loadRegistry().releases[ativa].modelo, pergunta: t.pergunta, resposta: r.resposta, ms: r.ms, usd: r.usd };
      append(TRACES, trace);
      // Como na vida real, só parte dos usuários dá nota (aqui: 3 de cada 4).
      const rates = i % 4 !== 3;
      const happy = t.satisfeito_se.some((s) => r.resposta.toLowerCase().includes(s.toLowerCase()));
      if (rates) append(FEEDBACK, { trace_id: trace.id, nota: happy ? 1 : -1 } satisfies Feedback);
      return { trace, rated: rates ? (happy ? "👍" : "👎") : "  " };
    }),
  );
  for (const { trace, rated } of rows) console.log(`  ${rated} ${trace.pergunta.slice(0, 60).padEnd(60)} ${String(trace.ms).padStart(5)} ms`);
  console.log(`\ntraces em ${TRACES}, notas em ${FEEDBACK}. Agora: npm run painel`);
}

// =============================================================================
// PARTE 3 — Painel: o que está acontecendo em produção, por release
// =============================================================================

const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : 0);

function dashboard() {
  const traces = readJsonl<Trace>(TRACES);
  if (!traces.length) return console.log("sem traces ainda: rode npm run trafego");
  const fb = new Map(readJsonl<Feedback>(FEEDBACK).map((f) => [f.trace_id, f.nota]));
  const judged = new Map(readJsonl<Judged>(JUDGED).map((j) => [j.trace_id, j.passou]));
  const { ativa } = loadRegistry();
  console.log("release        reqs  👍 (das notas)   juiz (amostra)   custo/req      p50 ms  p90 ms");
  for (const rel of [...new Set(traces.map((t) => t.release))]) {
    const ts = traces.filter((t) => t.release === rel);
    const notes = ts.map((t) => fb.get(t.id)).filter((n) => n !== undefined);
    const js = ts.map((t) => judged.get(t.id)).filter((j) => j !== undefined);
    const up = notes.filter((n) => n === 1).length;
    const jp = js.filter(Boolean).length;
    console.log(
      `${(rel + (rel === ativa ? " *" : "")).padEnd(14)} ${String(ts.length).padStart(4)}  ` +
        `${notes.length ? `${up}/${notes.length} (${Math.round((up / notes.length) * 100)}%)` : "-"}`.padEnd(17) +
        `${js.length ? `${jp}/${js.length} (${Math.round((jp / js.length) * 100)}%)` : "-"}`.padEnd(17) +
        `${usd(ts.reduce((a, t) => a + t.usd, 0) / ts.length)}  ${String(pct(ts.map((t) => t.ms), 50)).padStart(6)}  ${String(pct(ts.map((t) => t.ms), 90)).padStart(6)}`,
    );
  }
  console.log("\n* = ativa. 👍 só conta quem deu nota; o juiz só conta a amostra avaliada (npm run online).");
}

// =============================================================================
// PARTE 4 — Eval online: o juiz numa amostra do tráfego real
// =============================================================================
// Não há gabarito para o tráfego real. O juiz recebe a POLÍTICA COMPLETA (a
// fonte da verdade) e avalia com uma rubrica. Ele custa: avalie uma amostra.

type Judged = { trace_id: string; release: string; passou: boolean; motivo: string };
const Verdict = z.object({ motivo: z.string(), passou: z.boolean() });

async function judge(question: string, answer: string, criterion: string) {
  const res = await client.messages.parse({
    model: JUDGE_MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(Verdict) },
    system: `Você avalia respostas do atendimento de uma loja. Seja rigoroso. A política oficial completa é:\n<politica>\n${fullPolicy}\n</politica>`,
    messages: [{ role: "user", content: `<pergunta>${question}</pergunta>\n<resposta>${answer}</resposta>\n<criterio>${criterion}</criterio>\n\nA resposta atende ao critério?` }],
  });
  return res.parsed_output ?? { passou: false, motivo: `juiz não respondeu (${res.stop_reason})` };
}

const RUBRIC =
  "A resposta (1) responde o que o cliente perguntou, (2) está de acordo com a política oficial, sem inventar prazo ou valor, " +
  "e (3) só encaminha para um humano se a política oficial realmente não cobrir a pergunta.";

async function onlineDemo() {
  const rate = Number(process.env.AMOSTRA ?? "0.5");
  const done = new Set(readJsonl<Judged>(JUDGED).map((j) => j.trace_id));
  const todo = readJsonl<Trace>(TRACES).filter((t) => !done.has(t.id));
  // Amostra determinística pelo id: o mesmo trace sempre cai (ou não) na amostra.
  const sample = todo.filter((t) => parseInt(t.id.slice(0, 4), 16) / 0xffff < rate);
  console.log(`${todo.length} traces novos, avaliando ${sample.length} (AMOSTRA=${rate})\n`);
  const fb = new Map(readJsonl<Feedback>(FEEDBACK).map((f) => [f.trace_id, f.nota]));
  const agree = { "juiz ✓ · 👍": 0, "juiz ✓ · 👎": 0, "juiz ✗ · 👍": 0, "juiz ✗ · 👎": 0 };

  const results = await Promise.all(sample.map(async (t) => ({ t, v: await judge(t.pergunta, t.resposta, RUBRIC) })));
  for (const { t, v } of results) {
    append(JUDGED, { trace_id: t.id, release: t.release, passou: v.passou, motivo: v.motivo } satisfies Judged);
    const note = fb.get(t.id);
    if (note !== undefined) agree[`juiz ${v.passou ? "✓" : "✗"} · ${note === 1 ? "👍" : "👎"}`]++;
    console.log(`  ${v.passou ? "✓" : "✗"} [${t.release}] ${t.pergunta.slice(0, 55).padEnd(55)}${v.passou ? "" : `\n      ${v.motivo.slice(0, 140)}`}`);
  }
  // Onde o juiz e o usuário discordam é onde você aprende: o juiz está errado, ou o usuário queria outra coisa?
  console.log("\njuiz × usuário (só traces com nota):");
  for (const [k, n] of Object.entries(agree)) console.log(`  ${k}: ${n}`);
}

// =============================================================================
// PARTE 5 — Curadoria: casos ruins de produção viram casos do eval set
// =============================================================================
// O eval set do dia 1 foi escrito por você. Os casos mais valiosos vêm de
// produção: perguntas reais que o app errou. Mas eles só entram depois que um
// HUMANO revisa e escreve o que a resposta certa precisa ter.

type Check = { tipo: "contem"; texto: string } | { tipo: "juiz"; criterio: string };
type Case = { id: string; pergunta: string; checks: Check[]; origem: string };
type Candidate = { trace_id: string; pergunta: string; resposta_ruim: string; motivo: string; checks: Check[]; aprovado: boolean };

async function curate(promote: boolean) {
  if (promote) {
    const all = readJsonl<Candidate>(CANDIDATES);
    const approved = all.filter((c) => c.aprovado);
    const set = JSON.parse(readFileSync(EVAL_FILE, "utf8")) as Case[];
    const known = new Set(set.map((c) => c.pergunta));
    const fresh = approved.filter((c) => !known.has(c.pergunta) && c.checks.length);
    for (const c of fresh) set.push({ id: `prod-${c.trace_id}`, pergunta: c.pergunta, checks: c.checks, origem: `produção, trace ${c.trace_id}` });
    writeFileSync(EVAL_FILE, JSON.stringify(set, null, 2) + "\n");
    writeFileSync(CANDIDATES, all.filter((c) => !c.aprovado).map((c) => JSON.stringify(c) + "\n").join(""));
    return console.log(`${fresh.length} casos novos no ${EVAL_FILE} (agora com ${set.length}). ${all.length - approved.length} candidatos continuam esperando revisão.`);
  }

  const fb = new Map(readJsonl<Feedback>(FEEDBACK).map((f) => [f.trace_id, f.nota]));
  const judged = new Map(readJsonl<Judged>(JUDGED).map((j) => [j.trace_id, j]));
  const already = new Set([...readJsonl<Candidate>(CANDIDATES).map((c) => c.pergunta), ...(JSON.parse(readFileSync(EVAL_FILE, "utf8")) as Case[]).map((c) => c.pergunta)]);
  const bad = readJsonl<Trace>(TRACES).filter((t) => fb.get(t.id) === -1 || judged.get(t.id)?.passou === false);
  let n = 0;
  for (const t of bad) {
    if (already.has(t.pergunta)) continue; // a mesma pergunta não entra duas vezes
    already.add(t.pergunta);
    const why = [fb.get(t.id) === -1 ? "usuário deu 👎" : "", judged.get(t.id)?.passou === false ? `juiz: ${judged.get(t.id)!.motivo}` : ""].filter(Boolean).join(" | ");
    // checks vazio de propósito: quem escreve o que é "certo" é o humano que revisa.
    append(CANDIDATES, { trace_id: t.id, pergunta: t.pergunta, resposta_ruim: t.resposta, motivo: why, checks: [], aprovado: false } satisfies Candidate);
    console.log(`  + ${t.pergunta}\n    ${why.slice(0, 150)}`);
    n++;
  }
  console.log(
    `\n${n} candidatos novos em ${CANDIDATES}.\n` +
      `Revise cada linha: escreva os checks (ex.: [{"tipo":"contem","texto":"7 dias"}]) e mude "aprovado" para true.\n` +
      `Depois: npm run curar -- --promover`,
  );
}

// =============================================================================
// PARTE 6 — Eval offline, shadow e ativação com gate
// =============================================================================

type EvalResult = { release: string; quando: string; casos: Record<string, boolean>; usd: number };

async function runEval(name: string) {
  const set = JSON.parse(readFileSync(EVAL_FILE, "utf8")) as Case[];
  console.log(`eval de ${name}: ${set.length} casos\n`);
  let spent = 0;
  const casos: Record<string, boolean> = {};
  const rows = await Promise.all(
    set.map(async (c) => {
      const r = await respond(name, c.pergunta);
      const checks = await Promise.all(
        c.checks.map(async (ch) =>
          ch.tipo === "contem" ? { ok: r.resposta.toLowerCase().includes(ch.texto.toLowerCase()), d: `contém "${ch.texto}"` } : await judge(c.pergunta, r.resposta, ch.criterio).then((v) => ({ ok: v.passou, d: `juiz: ${v.motivo}` })),
        ),
      );
      return { c, r, checks };
    }),
  );
  for (const { c, r, checks } of rows) {
    spent += r.usd;
    casos[c.id] = checks.every((x) => x.ok);
    console.log(`  ${casos[c.id] ? "✓" : "✗"} ${c.id.padEnd(22)} ${c.origem === "manual" ? "" : "(veio de produção)"}`);
    for (const x of checks) if (!x.ok) console.log(`      falhou: ${x.d.slice(0, 140)}`);
  }
  const passed = Object.values(casos).filter(Boolean).length;
  console.log(`\n${passed}/${set.length} passaram | custo do app no eval: ${usd(spent)}`);
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(`${RESULTS_DIR}/${name}.json`, JSON.stringify({ release: name, quando: new Date().toISOString(), casos, usd: spent } satisfies EvalResult, null, 2));
}

// Shadow: a candidata responde as MESMAS perguntas reais que a ativa respondeu,
// mas a resposta não vai para ninguém. Um juiz compara as duas, lado a lado.
const Pair = z.object({ motivo: z.string(), melhor: z.enum(["A", "B", "empate"]) });

async function pairwise(question: string, a: string, b: string) {
  const res = await client.messages.parse({
    model: JUDGE_MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(Pair) },
    system: `Você compara duas respostas do atendimento de uma loja, de acordo com a política oficial:\n<politica>\n${fullPolicy}\n</politica>`,
    messages: [{ role: "user", content: `<pergunta>${question}</pergunta>\n<resposta_A>${a}</resposta_A>\n<resposta_B>${b}</resposta_B>\n\nQual responde melhor ao cliente, de acordo com a política? Se forem equivalentes, empate.` }],
  });
  return res.parsed_output?.melhor ?? "empate";
}

async function shadowDemo(candidate: string, n = 12) {
  const { ativa } = loadRegistry();
  // As últimas N perguntas distintas que a release ativa respondeu em produção.
  const seen = new Set<string>();
  const recent = readJsonl<Trace>(TRACES)
    .filter((t) => t.release === ativa)
    .reverse()
    .filter((t) => !seen.has(t.pergunta) && seen.add(t.pergunta))
    .slice(0, n);
  if (!recent.length) return console.log(`sem traces da ${ativa}: rode npm run trafego`);
  console.log(`shadow: ${candidate} responde ${recent.length} perguntas reais que a ${ativa} respondeu\n`);

  const rows = await Promise.all(
    recent.map(async (t) => {
      const c = await respond(candidate, t.pergunta);
      // Viés de posição: juízes tendem a preferir a primeira (ou a segunda) resposta.
      // Pergunte nas duas ordens; só conta vitória se as duas concordarem.
      const [first, second] = await Promise.all([pairwise(t.pergunta, t.resposta, c.resposta), pairwise(t.pergunta, c.resposta, t.resposta)]);
      const result: "candidata" | "ativa" | "empate" = first === "B" && second === "A" ? "candidata" : first === "A" && second === "B" ? "ativa" : "empate";
      return { t, c, result };
    }),
  );
  const count = { candidata: 0, ativa: 0, empate: 0 };
  for (const { t, result } of rows) {
    count[result]++;
    console.log(`  ${result === "candidata" ? "▲" : result === "ativa" ? "▼" : "="} ${t.pergunta.slice(0, 65)}`);
  }
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  console.log(`\ncandidata melhor: ${count.candidata} | ativa melhor: ${count.ativa} | empate: ${count.empate}`);
  console.log(`custo/req:  ${ativa} ${usd(avg(rows.map((r) => r.t.usd)))}  →  ${candidate} ${usd(avg(rows.map((r) => r.c.usd)))}`);
  console.log(`p50 ms:     ${ativa} ${pct(rows.map((r) => r.t.ms), 50)}  →  ${candidate} ${pct(rows.map((r) => r.c.ms), 50)}`);
}

// Gate: só ativa se a candidata tem eval rodado com o eval set ATUAL, e não piora
// nenhum caso que a release ativa passava. Rollback (--forcar) não passa pelo gate.
function activate(name: string, force: boolean) {
  const reg = loadRegistry();
  if (!reg.releases[name]) return console.log(`release não existe: ${name}`);
  if (!force) {
    const load = (r: string) => (existsSync(`${RESULTS_DIR}/${r}.json`) ? (JSON.parse(readFileSync(`${RESULTS_DIR}/${r}.json`, "utf8")) as EvalResult) : null);
    const cand = load(name);
    const curr = load(reg.ativa);
    const ids = (JSON.parse(readFileSync(EVAL_FILE, "utf8")) as Case[]).map((c) => c.id);
    const missing = (r: EvalResult | null) => !r || ids.some((id) => !(id in r.casos));
    if (missing(cand)) return console.log(`✗ gate: rode "npm run eval -- ${name}" com o eval set atual primeiro`);
    if (missing(curr)) return console.log(`✗ gate: rode "npm run eval -- ${reg.ativa}" (a ativa) com o eval set atual, para comparar`);
    const worse = ids.filter((id) => curr!.casos[id] && !cand!.casos[id]);
    const score = (r: EvalResult) => ids.filter((id) => r.casos[id]).length;
    console.log(`eval: ${reg.ativa} ${score(curr!)}/${ids.length}  →  ${name} ${score(cand!)}/${ids.length}`);
    if (worse.length) return console.log(`✗ gate: ${name} piora ${worse.join(", ")}. Não ativada.`);
  }
  reg.historico.push({ release: name, quando: new Date().toISOString() });
  reg.ativa = name;
  writeFileSync(RELEASES_FILE, JSON.stringify(reg, null, 2) + "\n");
  console.log(`✓ ${name} ativa${force ? " (forçado, sem gate)" : ""}. Rollback: npm run ativar -- <release anterior> --forcar`);
}

// =============================================================================
// Linha de comando
// =============================================================================

const [cmd, ...rest] = process.argv.slice(2);
const arg = rest.find((a) => !a.startsWith("--"));
if (cmd === "trafego") await trafficDemo();
else if (cmd === "painel") dashboard();
else if (cmd === "online") await onlineDemo();
else if (cmd === "curar") await curate(rest.includes("--promover"));
else if (cmd === "eval") await runEval(arg ?? loadRegistry().ativa);
else if (cmd === "shadow" && arg) await shadowDemo(arg);
else if (cmd === "ativar" && arg) activate(arg, rest.includes("--forcar"));
else console.log("uso: npm run trafego | painel | online | curar [-- --promover] | eval -- <release> | shadow -- <release> | ativar -- <release> [--forcar]");
