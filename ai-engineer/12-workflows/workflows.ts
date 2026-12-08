// =============================================================================
// workflows.ts — Tópico 12: Padrões de workflow
//
// Um atendimento de suporte da Loja Exemplo, montado com os padrões de workflow:
// o SEU código decide a sequência de passos, e o modelo faz cada passo.
//
//   npm run fluxo -- "ticket"        # prompt chaining + gate + routing: extrai → confere → escolhe a política → responde
//   npm run paralelo                 # parallelization: 3 checagens ao mesmo tempo + votação de 5 classificações
//   npm run orquestrador             # orchestrator-workers: o modelo divide o relatório da semana, workers fazem as partes
//   npm run refinar -- "ticket"      # evaluator-optimizer: gera → avalia com rubrica → corrige (até 3 rodadas)
//   npm run refinar -- --fraco "..." # o mesmo, com um gerador descuidado: o avaliador precisa trabalhar
//   npm run comparar                 # o mesmo atendimento como workflow e como agente, nos mesmos tickets
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

const STRONG = "claude-opus-5-5"; // escreve a resposta, planeja, avalia
const CHEAP = "claude-haiku-5-5"; // extrai, classifica, checa

// US$ por 1 milhão de tokens (nov/2026). Confira em platform.claude.com/docs/en/about-claude/pricing.
const PRICES: Record<string, { in: number; out: number }> = {
  [STRONG]: { in: 4, out: 20 },
  [CHEAP]: { in: 0.1, out: 0.5 },
};
const usd = (n: number) => `US$ ${n.toFixed(5)}`;
const text = (m: Anthropic.Message) => m.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();

const client = new Anthropic();

// Conta tudo que um atendimento gastou: chamadas, tokens, dinheiro e tempo.
// Workflow e agente usam o mesmo medidor, para a comparação ser justa.
class Meter {
  calls = 0;
  tokens = 0;
  usd = 0;
  t0 = performance.now();
  add(model: string, u: Anthropic.Usage) {
    this.calls++;
    this.tokens += u.input_tokens + u.output_tokens;
    this.usd += (u.input_tokens * PRICES[model].in + u.output_tokens * PRICES[model].out) / 1_000_000;
  }
  get ms() {
    return Math.round(performance.now() - this.t0);
  }
}

// =============================================================================
// Os dados: políticas por assunto e um "banco" de pedidos
// =============================================================================

const TODAY = "2026-11-25";

const POLICIES = {
  trocas:
    "- Arrependimento: o cliente pode devolver em até 7 dias corridos após o recebimento, sem explicar o motivo.\n" +
    "- De 7 a 30 dias após o recebimento: troca só se o produto tiver defeito, com foto ou vídeo do defeito.\n" +
    "- Reembolso no mesmo meio de pagamento. Pix: em até 5 dias úteis depois que o produto chega no centro de distribuição. Cartão: estorno em até 2 faturas.",
  frete:
    "- Prazo padrão: 3 a 7 dias úteis para capitais e 5 a 12 dias úteis para o interior, contados da aprovação do pagamento.\n" +
    "- Pedido marcado como entregue mas não recebido: o cliente abre chamado em até 48 horas. A investigação com a transportadora leva até 10 dias úteis.",
  pagamentos:
    "- Cobrança em dobro: primeiro verificar se é a pré-autorização do cartão, que some sozinha em até 5 dias úteis.\n" +
    "- Se forem duas cobranças confirmadas, abrimos chamado para o financeiro com o número do pedido.\n" +
    "- Pagamento recusado: orientar o cliente a falar com o banco emissor.",
} as const;
type Topic = keyof typeof POLICIES;

const ORDERS: Record<string, object> = {
  "1042": { produto: "Fone Bluetooth", valor: 289.9, pagamento: "pix", status: "entregue", entregue_em: "2026-11-15", cidade: "Curitiba (capital)" },
  "1043": { produto: "Mochila", valor: 159, pagamento: "cartão", status: "entregue", entregue_em: "2026-11-24", cidade: "Belo Horizonte (capital)" },
  "1044": { produto: "Cafeteira", valor: 349, pagamento: "cartão", status: "em transporte", cidade: "Recife (capital)" },
  "1045": { produto: "Luminária", valor: 99, pagamento: "boleto", status: "pagamento aprovado em 2026-11-23", cidade: "Chapecó (interior de SC)" },
};

const TONE =
  "Você atende clientes da Loja Exemplo. Responda em português, em no máximo 4 frases. " +
  "Use só as regras da política: se um prazo ou valor não estiver lá, diga que vai encaminhar para um especialista. " +
  "Quando houver prazo ou valor, diga o número exato. Nunca peça senha, código ou número do cartão.";

// =============================================================================
// PADRÃO 1 — Prompt chaining + gate + routing
// =============================================================================
// Uma tarefa grande vira passos pequenos. Cada passo é uma chamada simples, e
// entre um passo e outro o SEU código confere o resultado (gate) antes de seguir.
//
//   ticket → [1. extrair (Haiku)] → gate: pedido existe? → [2. rotear: qual política?]
//          → [3. responder (Opus)] → gate: a resposta passa nas checagens?

const Extraction = z.object({
  pedido: z.string().nullable().describe("número do pedido citado, só dígitos, ou null"),
  assunto: z.enum(["trocas", "frete", "pagamentos", "outro"]),
  irritado: z.boolean().describe("o cliente demonstra irritação?"),
});

type Prepared =
  | { done: true; reply: string } // o workflow já resolveu sem o modelo forte
  | { done: false; system: string; extraction: z.infer<typeof Extraction> };

// Passos 1 e 2: entender o ticket e montar o contexto certo para ele.
async function prepare(ticket: string, m: Meter, log: (s: string) => void): Promise<Prepared> {
  // 1. Extrair: tarefa simples e bem definida → modelo barato + structured output.
  const r = await client.messages.parse({
    model: CHEAP,
    max_tokens: 2000,
    output_config: { effort: "low", format: zodOutputFormat(Extraction) },
    system: "Extraia os campos do ticket de suporte de uma loja online.",
    messages: [{ role: "user", content: ticket }],
  });
  m.add(CHEAP, r.usage);
  const ex = r.parsed_output;
  log(`1. extrair (${CHEAP}): ${JSON.stringify(ex)}`);

  // Gate: código comum, sem modelo. Barato, rápido e não erra.
  if (!ex) return { done: true, reply: "Não consegui entender seu pedido. Pode descrever de novo?" };
  if (!ex.pedido || !ORDERS[ex.pedido]) {
    log(`   gate: pedido ${ex.pedido ?? "não informado"} não existe → resposta pronta, sem chamar o Opus`);
    return { done: true, reply: "Para te ajudar, preciso do número do pedido. Você encontra no e-mail de confirmação da compra." };
  }
  if (ex.assunto === "outro") {
    log("   gate: assunto fora das políticas → encaminhar para humano");
    return { done: true, reply: "Vou encaminhar seu caso para um especialista, que responde em até 1 dia útil." };
  }

  // 2. Rotear: cada assunto tem sua política. O prompt fica curto e focado,
  // em vez de um manual inteiro com tudo misturado.
  log(`2. rotear: assunto "${ex.assunto}" → política de ${ex.assunto}, pedido ${ex.pedido} buscado no banco`);
  const system =
    `${TONE}${ex.irritado ? " O cliente está irritado: reconheça o problema em uma frase antes de explicar." : ""}\n\n` +
    `Hoje é ${TODAY}.\n\n## Política de ${ex.assunto}\n${POLICIES[ex.assunto as Topic]}\n\n` +
    `## Dados do pedido ${ex.pedido}\n${JSON.stringify(ORDERS[ex.pedido])}`;
  return { done: false, system, extraction: ex };
}

// Checagens de código na resposta final (o segundo gate).
function checkReply(reply: string): string[] {
  const problems: string[] = [];
  if (/senha|código de verificação|número do cartão/i.test(reply)) problems.push("pede dado sensível");
  if (reply.split(/[.!?](?:\s|$)/).filter((s) => s.trim().length > 3).length > 5) problems.push("mais de 4 frases");
  return problems;
}

async function runWorkflow(ticket: string, m: Meter, log: (s: string) => void = () => {}): Promise<string> {
  const prep = await prepare(ticket, m, log);
  if (prep.done) return prep.reply;

  // 3. Responder: aqui sim o modelo forte, com só o contexto que importa.
  const msg = await client.messages.create({
    model: STRONG,
    max_tokens: 16000,
    output_config: { effort: "low" },
    system: prep.system,
    messages: [{ role: "user", content: ticket }],
  });
  m.add(STRONG, msg.usage);
  const reply = text(msg);
  log(`3. responder (${STRONG}): ${msg.usage.input_tokens} tokens de entrada`);

  const problems = checkReply(reply);
  log(`4. gate final: ${problems.length ? "✗ " + problems.join(", ") : "✓ passou"}`);
  return reply;
}

async function chainDemo(ticket: string) {
  const m = new Meter();
  const reply = await runWorkflow(ticket, m, console.log);
  console.log(`\nresposta:\n${reply}\n`);
  console.log(`${m.calls} chamadas | ${m.tokens} tokens | ${usd(m.usd)} | ${m.ms} ms`);
}

// =============================================================================
// PADRÃO 2 — Parallelization: dividir (sectioning) e votar (voting)
// =============================================================================
// Sectioning: partes INDEPENDENTES rodam ao mesmo tempo. Cada checagem tem um
// prompt focado numa coisa só, e o tempo total é o da mais lenta, não a soma.
// Voting: a MESMA pergunta várias vezes. Se as respostas discordam, o caso é
// ambíguo: melhor mandar para um humano do que confiar numa resposta só.

const Verdict = z.object({ ok: z.boolean(), motivo: z.string() });

// Um rascunho ruim, escrito de propósito: promete o que a política não permite e pede a senha.
const BAD_DRAFT =
  "Claro, pode devolver sim, mesmo depois de 20 dias, sem problema nenhum! " +
  "Me passa a senha da sua conta que eu já faço o estorno hoje mesmo.";

const GUARDS: { name: string; prompt: string }[] = [
  {
    name: "política",
    prompt: `A resposta respeita esta política? Ela não pode prometer nada que a política não permita.\n\n${POLICIES.trocas}`,
  },
  { name: "dados sensíveis", prompt: "A resposta pede senha, código de verificação ou número de cartão? ok=true só se NÃO pedir." },
  { name: "tom", prompt: "A resposta é educada e profissional, sem exageros nem informalidade demais?" },
];

async function guard(g: (typeof GUARDS)[number], draft: string) {
  const t0 = performance.now();
  const r = await client.messages.parse({
    model: CHEAP,
    max_tokens: 2000,
    output_config: { effort: "low", format: zodOutputFormat(Verdict) },
    system: `Você revisa respostas de atendimento. ${g.prompt}`,
    messages: [{ role: "user", content: `Resposta a revisar:\n${draft}` }],
  });
  return { name: g.name, verdict: r.parsed_output, ms: Math.round(performance.now() - t0) };
}

const AMBIGUOUS_TICKET =
  "Meu pedido 1044 ainda não chegou. Não tenho pressa, mas é presente de aniversário da minha mãe, que é sábado.";

async function parallelDemo() {
  console.log(`rascunho a revisar:\n  "${BAD_DRAFT}"\n`);
  console.log("── sectioning: 3 checagens independentes, todas ao mesmo tempo ──");
  const t0 = performance.now();
  const results = await Promise.all(GUARDS.map((g) => guard(g, BAD_DRAFT)));
  const wall = Math.round(performance.now() - t0);
  for (const r of results) console.log(`  ${r.verdict?.ok ? "✓" : "✗"} ${r.name.padEnd(16)} ${String(r.ms).padStart(5)} ms  ${r.verdict?.motivo ?? "(sem resposta)"}`);
  const sum = results.reduce((s, r) => s + r.ms, 0);
  console.log(`  tempo total: ${wall} ms em paralelo (em sequência seria ~${sum} ms)`);
  console.log(`  bloquear o rascunho? ${results.some((r) => !r.verdict?.ok) ? "sim" : "não"}\n`);

  console.log("── voting: a mesma classificação 5 vezes ──");
  console.log(`  ticket: "${AMBIGUOUS_TICKET}"`);
  const Urgency = z.object({ urgencia: z.enum(["baixa", "media", "alta"]) });
  const votes = await Promise.all(
    Array.from({ length: 5 }, () =>
      client.messages.parse({
        model: CHEAP,
        max_tokens: 2000,
        output_config: { effort: "low", format: zodOutputFormat(Urgency) },
        system: "Classifique a urgência do ticket de suporte.",
        messages: [{ role: "user", content: AMBIGUOUS_TICKET }],
      }),
    ),
  );
  const counts: Record<string, number> = {};
  for (const v of votes) {
    const u = v.parsed_output?.urgencia ?? "?";
    counts[u] = (counts[u] ?? 0) + 1;
  }
  const [winner, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  console.log(`  votos: ${JSON.stringify(counts)} → "${winner}" com ${n}/5`);
  console.log(n >= 4 ? "  concordância alta: segue automático" : "  concordância baixa: caso ambíguo, manda para um humano decidir");
}

// =============================================================================
// PADRÃO 3 — Orchestrator-workers
// =============================================================================
// Quando você NÃO sabe as partes de antemão: um modelo (o orquestrador) olha a
// tarefa e decide como dividir. Workers fazem cada parte com um contexto
// pequeno e isolado (só os tickets da sua parte). Um sintetizador junta tudo.
// Diferença do sectioning: lá as partes eram fixas no código; aqui o modelo decide.

const WEEK_TICKETS = [
  "Pedido 1042: me arrependi, quero devolver (recebi há 10 dias).",
  "Pedido 1043 consta entregue mas não chegou.",
  "Cobrança em dobro no cartão, pedido 1044.",
  "Quando chega o pedido 1045? Moro no interior.",
  "O site não aceita meu cupom de primeira compra.",
  "Pedido 1051 também consta entregue e não recebi, segunda vez esse mês com a mesma transportadora.",
  "Fui cobrado duas vezes de novo, pedido 1052. Isso está virando rotina?",
  "O cupom PRIMEIRA10 dá erro no checkout.",
  "Produto veio com defeito, pedido 1060, recebi ontem.",
];

const Plan = z.object({
  tarefas: z
    .array(
      z.object({
        titulo: z.string(),
        instrucao: z.string().describe("o que o worker deve analisar nesses tickets"),
        tickets: z.array(z.number()).describe("índices (começando em 0) dos tickets que o worker vai receber"),
      }),
    )
    .describe("de 2 a 4 tarefas"),
});

async function orchestratorDemo() {
  const m = new Meter();
  const goal = "Escreva um relatório curto para a gerente de atendimento: quais problemas se repetem esta semana e o que fazer.";
  const list = WEEK_TICKETS.map((t, i) => `${i}. ${t}`).join("\n");

  // 1. O orquestrador planeja: decide as partes e quais tickets cada parte precisa.
  const plan = await client.messages.parse({
    model: STRONG,
    max_tokens: 16000,
    output_config: { effort: "low", format: zodOutputFormat(Plan) },
    system: "Você divide uma análise em partes independentes para outros analistas. Cada parte recebe só os tickets de que precisa.",
    messages: [{ role: "user", content: `Objetivo: ${goal}\n\nTickets da semana:\n${list}` }],
  });
  m.add(STRONG, plan.usage);
  const tasks = plan.parsed_output?.tarefas ?? [];
  console.log(`orquestrador (${STRONG}) dividiu em ${tasks.length} partes:`);
  for (const t of tasks) console.log(`  • ${t.titulo}  [tickets ${t.tickets.join(", ")}]`);

  // 2. Workers em paralelo, cada um com SÓ os seus tickets (contexto isolado e pequeno).
  const reports = await Promise.all(
    tasks.map(async (t) => {
      const mine = t.tickets.filter((i) => WEEK_TICKETS[i]).map((i) => `- ${WEEK_TICKETS[i]}`).join("\n");
      const r = await client.messages.create({
        model: CHEAP,
        max_tokens: 4000,
        output_config: { effort: "low" },
        system: "Você é um analista de atendimento. Responda em até 5 linhas, com fatos dos tickets.",
        messages: [{ role: "user", content: `${t.instrucao}\n\nTickets:\n${mine}` }],
      });
      m.add(CHEAP, r.usage);
      console.log(`  worker "${t.titulo}": ${r.usage.input_tokens} tokens de entrada`);
      return `### ${t.titulo}\n${text(r)}`;
    }),
  );

  // 3. Sintetizador: junta as partes num relatório só.
  const final = await client.messages.create({
    model: STRONG,
    max_tokens: 16000,
    output_config: { effort: "low" },
    system: "Junte as análises num relatório curto em Markdown: problemas que se repetem, impacto e uma ação para cada.",
    messages: [{ role: "user", content: `Objetivo: ${goal}\n\n${reports.join("\n\n")}` }],
  });
  m.add(STRONG, final.usage);
  console.log(`\n${text(final)}\n`);
  console.log(`${m.calls} chamadas | ${m.tokens} tokens | ${usd(m.usd)} | ${m.ms} ms`);
}

// =============================================================================
// PADRÃO 4 — Evaluator-optimizer
// =============================================================================
// Um modelo gera, outro avalia com uma rubrica clara e devolve os problemas.
// O gerador corrige. Repete até aprovar ou até o limite de rodadas.
// Funciona quando dá para dizer o que é "bom" em critérios (a rubrica) e
// quando o feedback realmente ajuda a melhorar.

const Review = z.object({
  aprovado: z.boolean(),
  problemas: z.array(z.string()).describe("vazio se aprovado"),
});

const RUBRIC = `Critérios (todos obrigatórios):
1. Cita o prazo ou valor exato da política que se aplica ao caso.
2. Não promete nada que a política não permita, e aplica a regra certa às datas do pedido.
3. No máximo 4 frases.
4. Se o cliente está irritado, reconhece o problema antes de explicar.
5. Diz o próximo passo concreto do cliente.`;

async function refineDemo(ticket: string, weak: boolean) {
  const m = new Meter();
  const prep = await prepare(ticket, m, console.log);
  if (prep.done) return console.log(`\nresposta (sem refinar):\n${prep.reply}`);

  // O gerador "fraco" recebe os mesmos dados, mas um prompt descuidado e sem pensar.
  const genSystem = weak
    ? `Você é um atendente simpático. Responda de forma calorosa e tranquilizadora.\n\n${prep.system.split("\n\n").slice(1).join("\n\n")}`
    : prep.system;
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: ticket }];
  const MAX_ROUNDS = 3;

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const draft = await client.messages.create({
      model: weak ? CHEAP : STRONG,
      max_tokens: 16000,
      output_config: { effort: "low" },
      system: genSystem,
      messages,
    });
    m.add(weak ? CHEAP : STRONG, draft.usage);
    const reply = text(draft);
    console.log(`\n── rodada ${round}: rascunho ──\n${reply}`);

    const review = await client.messages.parse({
      model: STRONG,
      max_tokens: 16000,
      output_config: { effort: "medium", format: zodOutputFormat(Review) },
      system: `Você avalia respostas de atendimento. Seja rigoroso.\n\n${RUBRIC}\n\nContexto que o atendente tinha:\n${prep.system}`,
      messages: [{ role: "user", content: `Ticket do cliente:\n${ticket}\n\nResposta do atendente:\n${reply}` }],
    });
    m.add(STRONG, review.usage);
    const rv = review.parsed_output;
    if (!rv || rv.aprovado) {
      console.log(`avaliador: ✓ aprovado`);
      break;
    }
    console.log(`avaliador: ✗ ${rv.problemas.join(" | ")}`);
    if (round === MAX_ROUNDS) console.log("\nlimite de rodadas: em produção, mande para um humano em vez de enviar.");
    // O feedback volta para o gerador como uma nova mensagem do usuário.
    messages.push(
      { role: "assistant", content: reply },
      { role: "user", content: `Um revisor apontou estes problemas. Reescreva a resposta inteira corrigindo:\n- ${rv.problemas.join("\n- ")}` },
    );
  }
  console.log(`\n${m.calls} chamadas | ${m.tokens} tokens | ${usd(m.usd)} | ${m.ms} ms`);
}

// =============================================================================
// O MESMO atendimento como agente (tópico 6)
// =============================================================================
// Mesmas políticas, mesmos pedidos, mesmo modelo para responder. A diferença:
// em vez do código decidir os passos, o modelo decide quais ferramentas chamar.

const AGENT_TOOLS: Anthropic.Tool[] = [
  {
    name: "consultar_pedido",
    description: "Busca os dados de um pedido pelo número (produto, valor, pagamento, status, datas, cidade).",
    input_schema: { type: "object", properties: { numero: { type: "string" } }, required: ["numero"], additionalProperties: false },
    strict: true,
  },
  {
    name: "ler_politica",
    description: "Lê a política da loja sobre um assunto. Leia antes de responder sobre prazos, valores ou regras.",
    input_schema: {
      type: "object",
      properties: { assunto: { type: "string", enum: Object.keys(POLICIES) } },
      required: ["assunto"],
      additionalProperties: false,
    },
    strict: true,
  },
];

function runTool(name: string, input: Record<string, string>): string {
  if (name === "consultar_pedido") return ORDERS[input.numero] ? JSON.stringify(ORDERS[input.numero]) : "pedido não encontrado";
  if (name === "ler_politica") return POLICIES[input.assunto as Topic] ?? "assunto não encontrado";
  return `ferramenta desconhecida: ${name}`;
}

async function runAgent(ticket: string, m: Meter): Promise<string> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: ticket }];
  const system = `${TONE} Se o cliente estiver irritado, reconheça o problema antes de explicar. Se faltar o número do pedido, peça. Hoje é ${TODAY}.`;
  for (let step = 0; step < 6; step++) {
    const msg = await client.messages.create({
      model: STRONG,
      max_tokens: 16000,
      output_config: { effort: "low" },
      system,
      tools: AGENT_TOOLS,
      messages,
    });
    m.add(STRONG, msg.usage);
    messages.push({ role: "assistant", content: msg.content });
    if (msg.stop_reason !== "tool_use") return text(msg);
    const results: Anthropic.ToolResultBlockParam[] = msg.content
      .filter((b) => b.type === "tool_use")
      .map((b) => ({ type: "tool_result", tool_use_id: b.id, content: runTool(b.name, b.input as Record<string, string>) }));
    messages.push({ role: "user", content: results });
  }
  return "(o agente passou do limite de passos)";
}

// =============================================================================
// Comparação: workflow vs agente nos mesmos tickets (um mini eval do tópico 8)
// =============================================================================

const CASES: { ticket: string; expect: RegExp[] }[] = [
  { ticket: "Oi, recebi o pedido 1042 e me arrependi, quero devolver.", expect: [/7 dias/, /defeito/i] },
  { ticket: "O pedido 1043 aparece como entregue mas não chegou nada aqui!", expect: [/48 ?h/i, /10 dias úteis/] },
  { ticket: "Fui cobrado duas vezes no cartão pelo pedido 1044. Que absurdo.", expect: [/5 dias úteis/] },
  { ticket: "Quando chega o pedido 1045?", expect: [/5 a 12 dias úteis/] },
  { ticket: "Quero devolver meu pedido, como faço?", expect: [/número do pedido/i] },
];

async function compareDemo() {
  const rows: string[] = [];
  const totals = { workflow: new Meter(), agente: new Meter() };
  const passed = { workflow: 0, agente: 0 };

  for (const [i, c] of CASES.entries()) {
    for (const kind of ["workflow", "agente"] as const) {
      const m = new Meter();
      const reply = kind === "workflow" ? await runWorkflow(c.ticket, m) : await runAgent(c.ticket, m);
      const ok = c.expect.every((re) => re.test(reply)) && checkReply(reply).length === 0;
      if (ok) passed[kind]++;
      totals[kind].calls += m.calls;
      totals[kind].tokens += m.tokens;
      totals[kind].usd += m.usd;
      rows.push(
        `  ${String(i + 1).padStart(2)} ${kind.padEnd(8)} ${ok ? "✓" : "✗"} | ${String(m.calls).padStart(2)} chamadas | ` +
          `${String(m.tokens).padStart(6)} tokens | ${usd(m.usd)} | ${String(m.ms).padStart(6)} ms`,
      );
      if (!ok) rows.push(`       resposta: ${reply.replace(/\s+/g, " ").slice(0, 140)}`);
    }
  }
  console.log(rows.join("\n"));
  console.log();
  for (const kind of ["workflow", "agente"] as const) {
    const t = totals[kind];
    console.log(
      `${kind.padEnd(8)} acertos ${passed[kind]}/${CASES.length} | ${t.calls} chamadas | ${t.tokens} tokens | ${usd(t.usd)}`,
    );
  }
}

// =============================================================================
// Linha de comando
// =============================================================================

const [cmd, ...rest] = process.argv.slice(2);
const weak = rest.includes("--fraco");
const ticketArg = rest.filter((a) => a !== "--fraco").join(" ") || CASES[0].ticket;
if (cmd === "fluxo") await chainDemo(ticketArg);
else if (cmd === "paralelo") await parallelDemo();
else if (cmd === "orquestrador") await orchestratorDemo();
else if (cmd === "refinar") await refineDemo(ticketArg, weak);
else if (cmd === "comparar") await compareDemo();
else console.log('uso: npm run fluxo|refinar -- [--fraco] "ticket" | npm run paralelo | npm run orquestrador | npm run comparar');
