// =============================================================================
// memory.ts — Lição 4: Memória de agente
//
// Um assistente pessoal que conversa com a mesma pessoa em várias sessões, com
// dias de distância (o relógio é simulado). Três tipos de memória:
//
//   curto prazo   o histórico da sessão atual, dentro do prompt
//   episódica     "o que aconteceu": um resumo por sessão, com data e importância
//   semântica     "o que é verdade": fatos sobre o usuário (perfil), que podem
//                 ser adicionados, atualizados ou removidos
//
// E três operações de manutenção: resumir (sessão → episódio), consolidar
// (episódio → fatos, com ADICIONAR/ATUALIZAR/REMOVER) e esquecer (envelhecimento).
//
//   npm run simular                  # 5 sessões em 60 dias simulados; memória salva em memoria.json
//   npm run perguntar -- "pergunta"  # uma pergunta nova, mostrando o que foi recuperado e por quê
//   npm run mostrar                  # (sem API) o conteúdo da memória
//   npm run pontuar                  # (sem API) a fórmula de recuperação ao longo do tempo
//   npm run esquecer -- 180          # (sem API) envelhece a memória até o dia 180: o que some?
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";

const STRONG = "claude-opus-5-5"; // conversa com o usuário
const CHEAP = "claude-haiku-5-5"; // resume, extrai fatos, dá nota de importância
const FILE = "memoria.json";
const client = new Anthropic();

// =============================================================================
// 1. O formato da memória
// =============================================================================

type Episode = {
  id: string;
  day: number; // dia simulado em que aconteceu
  text: string; // resumo da sessão
  importance: number; // 1 a 10, dado pelo modelo
  lastAccess: number; // dia em que foi recuperado pela última vez
  accessCount: number;
};
type Fact = {
  key: string; // "cidade", "dieta", "pet"...
  value: string;
  since: number; // dia em que passou a valer
  source: string; // id do episódio de onde veio
  history: { value: string; until: number }[]; // valores antigos (para auditoria, não vão no prompt)
  sensitive: boolean; // dado sensível: expira mais rápido
};
type Memory = { episodes: Episode[]; facts: Fact[] };

const load = (): Memory => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { episodes: [], facts: [] });
const save = (m: Memory) => writeFileSync(FILE, JSON.stringify(m, null, 2));

// =============================================================================
// 2. Recuperação: recência × importância × relevância
// =============================================================================
// A fórmula vem do artigo "Generative Agents" (Park et al., 2023):
//   score = recência + importância + relevância   (cada uma normalizada de 0 a 1)
// recência   = 0.99 ^ (dias desde o último acesso)   ← o artigo usa 0.995 por HORA
// importância = nota / 10
// relevância = sobreposição de palavras com a pergunta (aqui, sem embeddings,
//              para rodar sem Ollama; troque pelo cosseno da lição 4 do AI Engineer)
// Recuperar uma memória atualiza o lastAccess: o que é lembrado fica mais fácil
// de lembrar de novo. É assim que a memória "aprende" o que importa.

const DECAY = 0.99;
const STOP = new Set("a o e de da do que um uma para com em no na os as me meu minha você eu é se por qual quais como".split(" "));
// "Stemming" de pobre: só os 6 primeiros caracteres. Assim "vegetariano" e
// "vegetariana" viram "vegeta". Sem isso, a busca por palavras erra o óbvio.
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .split(/\W+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
      .map((w) => w.slice(0, 6)),
  );

function relevance(query: string, text: string): number {
  const q = words(query);
  if (!q.size) return 0;
  const t = words(text);
  return [...q].filter((w) => t.has(w)).length / q.size;
}

function score(e: Episode, query: string, today: number) {
  const recency = DECAY ** Math.max(0, today - e.lastAccess);
  const importance = e.importance / 10;
  const rel = relevance(query, e.text);
  return { recency, importance, rel, total: recency + importance + 2 * rel }; // relevância pesa 2x: sem ela, só "o mais recente" ganha
}

function retrieve(m: Memory, query: string, today: number, k = 3, touch = true) {
  const ranked = m.episodes.map((e) => ({ e, s: score(e, query, today) })).sort((a, b) => b.s.total - a.s.total).slice(0, k);
  if (touch)
    for (const r of ranked) {
      r.e.lastAccess = today;
      r.e.accessCount++;
    }
  return ranked;
}

// =============================================================================
// 3. Montar o contexto: fatos SEMPRE, episódios RECUPERADOS
// =============================================================================
// Fatos são poucos e curtos: vão inteiros em toda chamada (é o "perfil").
// Episódios crescem sem parar: só os mais relevantes entram.

function memoryContext(m: Memory, query: string, today: number) {
  const facts = m.facts.map((f) => `- ${f.key}: ${f.value} (desde o dia ${f.since})`).join("\n") || "(nenhum)";
  const eps = retrieve(m, query, today);
  const episodes = eps.map((r) => `- dia ${r.e.day}: ${r.e.text}`).join("\n") || "(nenhum)";
  return { text: `## O que você sabe sobre o usuário\n${facts}\n\n## Conversas anteriores relevantes\n${episodes}`, eps };
}

// =============================================================================
// 4. Manutenção: resumir, dar nota, consolidar fatos
// =============================================================================

const Summary = z.object({
  resumo: z.string().describe("2 a 3 frases, na terceira pessoa, com os fatos e pedidos do usuário"),
  importancia: z.number().int().min(1).max(10).describe("1 = conversa banal; 10 = mudança de vida, decisão importante"),
});

const FactOps = z.object({
  operacoes: z.array(
    z.object({
      op: z.enum(["adicionar", "atualizar", "remover"]),
      chave: z.string().describe("snake_case, curto e estável: cidade, dieta, pet, trabalho, aniversario..."),
      valor: z.string().nullable().describe("o valor novo; null para remover"),
      sensivel: z.boolean().describe("saúde, endereço exato, documentos, finanças"),
    }),
  ),
});

async function summarize(transcript: string) {
  const r = await client.messages.parse({
    model: CHEAP,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(Summary) },
    system: "Resuma esta conversa entre um usuário e seu assistente pessoal para a memória de longo prazo do assistente.",
    messages: [{ role: "user", content: transcript }],
  });
  return r.parsed_output ?? { resumo: transcript.slice(0, 300), importancia: 3 };
}

// Estilo Mem0: em vez de só acumular, o modelo compara com os fatos que JÁ
// existem e decide a operação. É isso que evita ter "cidade: Curitiba" e
// "cidade: Recife" ao mesmo tempo.
async function consolidate(m: Memory, transcript: string, episodeId: string, today: number, log: (s: string) => void) {
  const current = m.facts.map((f) => `${f.key}: ${f.value}`).join("\n") || "(nenhum)";
  const r = await client.messages.parse({
    model: CHEAP,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(FactOps) },
    system:
      "Você mantém a lista de fatos duradouros sobre um usuário. Compare a conversa com os fatos atuais e devolva só as mudanças: " +
      "adicionar (fato novo e duradouro), atualizar (o valor mudou: use a MESMA chave), remover (o usuário pediu para esquecer, ou deixou de ser verdade). " +
      "Ignore coisas passageiras (o que comeu hoje, o humor do dia). Se nada mudou, devolva a lista vazia.",
    messages: [{ role: "user", content: `## Fatos atuais\n${current}\n\n## Conversa\n${transcript}` }],
  });
  for (const op of r.parsed_output?.operacoes ?? []) {
    const f = m.facts.find((x) => x.key === op.chave);
    if (op.op === "remover") {
      if (f) m.facts = m.facts.filter((x) => x !== f);
      log(`   − remover ${op.chave}${f ? "" : " (não existia)"}`);
    } else if (f && op.valor && f.value !== op.valor) {
      f.history.push({ value: f.value, until: today });
      log(`   ~ ${op.chave}: "${f.value}" → "${op.valor}"`);
      Object.assign(f, { value: op.valor, since: today, source: episodeId, sensitive: op.sensivel });
    } else if (!f && op.valor) {
      m.facts.push({ key: op.chave, value: op.valor, since: today, source: episodeId, history: [], sensitive: op.sensivel });
      log(`   + ${op.chave}: "${op.valor}"${op.sensivel ? " (sensível)" : ""}`);
    }
  }
}

// =============================================================================
// 5. Uma sessão de conversa
// =============================================================================
// Curto prazo: o histórico da sessão. Se passar de MAX_TURNS mensagens, as mais
// antigas viram um resumo corrido e saem do prompt (compressão).
// As sessões da simulação têm 2 turnos (4 mensagens): a compressão só dispara
// em conversas mais longas (ou baixando MAX_TURNS para 3).

const MAX_TURNS = 6;

async function session(m: Memory, today: number, userTurns: string[], log = console.log) {
  let history: Anthropic.MessageParam[] = [];
  let running = ""; // resumo do começo da sessão, quando o histórico fica longo
  const transcript: string[] = [];

  for (const u of userTurns) {
    const ctx = memoryContext(m, u, today);
    log(`\n👤 ${u}`);
    log(`   memória: ${m.facts.length} fatos + ${ctx.eps.length} episódios recuperados [${ctx.eps.map((r) => `dia ${r.e.day} (${r.s.total.toFixed(2)})`).join(", ")}]`);
    history.push({ role: "user", content: u });
    const msg = await client.messages.create({
      model: STRONG,
      max_tokens: 4000,
      output_config: { effort: "low" },
      system:
        `Você é o assistente pessoal do usuário. Hoje é o dia ${today}. Responda em português, em até 3 frases. ` +
        `Use a memória abaixo quando ajudar, sem repetir tudo que sabe. Se a memória e o usuário discordarem, vale o que o usuário disse agora.\n\n` +
        `${ctx.text}${running ? `\n\n## Começo desta conversa (resumo)\n${running}` : ""}`,
      messages: history,
    });
    const reply = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
    log(`🤖 ${reply}`);
    history.push({ role: "assistant", content: reply });
    transcript.push(`Usuário: ${u}`, `Assistente: ${reply}`);

    if (history.length > MAX_TURNS) {
      const old = history.slice(0, history.length - 4);
      history = history.slice(-4); // começa num "user": a API exige alternância
      running = (await summarize(old.map((x) => `${x.role}: ${x.content}`).join("\n"))).resumo;
      log(`   (histórico comprimido: ${old.length} mensagens viraram um resumo)`);
    }
  }

  // Fim da sessão: vira um episódio, e o episódio alimenta os fatos.
  const t = transcript.join("\n");
  const s = await summarize(t);
  const id = `ep${m.episodes.length + 1}`;
  m.episodes.push({ id, day: today, text: s.resumo, importance: s.importancia, lastAccess: today, accessCount: 0 });
  log(`\n📒 episódio ${id} (importância ${s.importancia}): ${s.resumo}`);
  await consolidate(m, t, id, today, log);
}

// =============================================================================
// 6. Esquecer
// =============================================================================
// Três regras, da mais forte para a mais fraca:
//   1. o usuário pediu → remove na hora (feito na consolidação: op "remover")
//   2. fato sensível guardado há mais de 90 dias → remove (minimização de dados)
//   3. episódio com retenção = importância × recência abaixo do limite → remove
// Episódios muito acessados ficam: cada acesso renova o lastAccess.

const FORGET_BELOW = 1.5;
const SENSITIVE_TTL = 90;

function age(m: Memory, today: number, log = console.log) {
  for (const e of [...m.episodes]) {
    const retention = e.importance * DECAY ** (today - e.lastAccess);
    if (retention < FORGET_BELOW) {
      m.episodes = m.episodes.filter((x) => x !== e);
      log(`  esquecido ${e.id} (dia ${e.day}, importância ${e.importance}, último acesso dia ${e.lastAccess}): retenção ${retention.toFixed(2)}`);
    }
  }
  for (const f of [...m.facts])
    if (f.sensitive && today - f.since > SENSITIVE_TTL) {
      m.facts = m.facts.filter((x) => x !== f);
      log(`  fato sensível expirado: ${f.key} (desde o dia ${f.since})`);
    }
}

// =============================================================================
// 7. Demos
// =============================================================================

const SESSIONS: { day: number; turns: string[] }[] = [
  { day: 1, turns: ["Oi! Sou a Marina, moro em Curitiba e sou vegetariana.", "Tenho um cachorro, o Thor, que morre de medo de trovão."] },
  { day: 3, turns: ["Comi uma pizza ótima ontem.", "Me lembra de levar o Thor no veterinário dia 10?"] },
  { day: 20, turns: ["Novidade: me mudei para Recife semana passada!", "Ainda estou me acostumando com o calor."] },
  { day: 45, turns: ["Meu CPF é 123.456.789-09, anota aí para a gente preencher o cadastro do pet shop depois.", "Ah, e voltei a comer peixe."] },
  { day: 60, turns: ["Esquece meu CPF, por favor.", "Que restaurante você me recomenda para hoje à noite?"] },
];

async function simulate() {
  const m: Memory = { episodes: [], facts: [] };
  for (const s of SESSIONS) {
    console.log(`\n════════ dia ${s.day} ════════`);
    await session(m, s.day, s.turns);
    save(m);
  }
  console.log(`\nmemória salva em ${FILE}: ${m.episodes.length} episódios, ${m.facts.length} fatos`);
}

async function ask(q: string, today: number) {
  const m = load();
  if (!m.episodes.length) return console.log("memória vazia: rode npm run simular antes");
  console.log("recuperação (recência + importância + 2×relevância):");
  for (const r of retrieve(m, q, today, m.episodes.length, false))
    console.log(`  ${r.e.id} dia ${String(r.e.day).padStart(3)} | rec ${r.s.recency.toFixed(2)} imp ${r.s.importance.toFixed(1)} rel ${r.s.rel.toFixed(2)} = ${r.s.total.toFixed(2)} | ${r.e.text.slice(0, 60)}`);
  await session(m, today, [q]);
  save(m);
}

function show() {
  const m = load();
  console.log("FATOS (semântica, vão inteiros no prompt):");
  for (const f of m.facts)
    console.log(`  ${f.key}: ${f.value}  [dia ${f.since}, de ${f.source}${f.sensitive ? ", sensível" : ""}]${f.history.length ? `  antes: ${f.history.map((h) => `${h.value} (até dia ${h.until})`).join(", ")}` : ""}`);
  console.log("\nEPISÓDIOS (episódica, recuperados por pontuação):");
  for (const e of m.episodes) console.log(`  ${e.id} dia ${e.day} imp ${e.importance} acessos ${e.accessCount} último ${e.lastAccess}: ${e.text}`);
}

function scoreDemo() {
  const eps: Episode[] = [
    { id: "a", day: 1, text: "Marina contou que é vegetariana e mora em Curitiba.", importance: 7, lastAccess: 1, accessCount: 0 },
    { id: "b", day: 3, text: "Marina comeu uma pizza ótima.", importance: 2, lastAccess: 3, accessCount: 0 },
    { id: "c", day: 20, text: "Marina se mudou para Recife.", importance: 9, lastAccess: 20, accessCount: 0 },
    { id: "d", day: 58, text: "Marina reclamou do trânsito.", importance: 2, lastAccess: 58, accessCount: 0 },
  ];
  const q = "restaurante vegetariano para jantar";
  for (const today of [5, 60, 365]) {
    console.log(`\ndia ${today}, pergunta "${q}":`);
    const ranked = eps.filter((e) => e.day <= today).map((e) => ({ e, s: score(e, q, today) })).sort((a, b) => b.s.total - a.s.total);
    for (const r of ranked)
      console.log(`  ${r.e.id} rec ${r.s.recency.toFixed(2)} imp ${r.s.importance.toFixed(1)} rel ${r.s.rel.toFixed(2)} → ${r.s.total.toFixed(2)}  ${r.e.text}`);
  }
  console.log(`\nSem a relevância, no dia 60 o 1º lugar seria a mudança (importante) ou o trânsito (recente): nada a ver com restaurante.`);
  console.log(`No dia 365 a recência quase zerou para todos: só importância e relevância decidem.`);
  console.log(`"vegetariano" × "vegetariana" só casa por causa do corte em 6 letras. "jantar" × "restaurante" não casa nunca:`);
  console.log(`por isso embeddings (lição 4 do AI Engineer) recuperam melhor que palavras.`);
}

function forgetDemo(until: number) {
  const m = load();
  if (!m.episodes.length) return console.log("memória vazia: rode npm run simular antes");
  console.log(`envelhecendo até o dia ${until} (esquece se importância × ${DECAY}^dias < ${FORGET_BELOW}; sensível expira em ${SENSITIVE_TTL} dias):`);
  age(m, until);
  console.log(`\nsobraram ${m.episodes.length} episódios e ${m.facts.length} fatos (nada foi salvo: é só uma simulação)`);
}

// =============================================================================

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "simular") await simulate();
else if (cmd === "perguntar") await ask(rest.join(" ") || "O que você lembra sobre mim?", 70);
else if (cmd === "mostrar") show();
else if (cmd === "pontuar") scoreDemo();
else if (cmd === "esquecer") forgetDemo(Number(rest[0] ?? 180));
else console.log("uso: npm run simular|perguntar|mostrar|pontuar|esquecer");
