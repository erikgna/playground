// =============================================================================
// multi.ts — Lição 6: Multi-agentes
//
// Dois problemas diferentes, dois padrões diferentes:
//
// A) Pesquisa com MUITO material (3 fornecedores × 3 documentos longos):
//    unico       um agente lê tudo num contexto só
//    supervisor  um supervisor delega cada fornecedor a um subagente com contexto
//                PRÓPRIO; o supervisor só vê os resumos ("agents as tools")
//
// B) Atendimento em que a conversa muda de dono:
//    handoff     triagem → especialista. O especialista ASSUME a conversa
//                (mesmo histórico, outro system prompt, outras ferramentas)
//
//   npm run unico
//   npm run supervisor
//   PALAVRAS=25 npm run supervisor   # resumos curtos demais: o "telefone sem fio" perde fatos
//   npm run comparar                 # unico × supervisor × supervisor-25: fatos, tokens, maior contexto, tempo
//   npm run handoff -- "mensagem"    # triagem → financeiro → técnico
//   npm run corpus                   # (sem API) tamanho dos documentos e onde estão os fatos-chave
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";

const STRONG = "claude-opus-5-5";
const CHEAP = "claude-haiku-5-5";
const PRICES: Record<string, { in: number; out: number }> = { [STRONG]: { in: 4, out: 20 }, [CHEAP]: { in: 0.1, out: 0.5 } };
const client = new Anthropic();
const text = (m: Anthropic.Message) => m.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();

// Mede o que importa em multi-agente: não só o total, mas o MAIOR contexto que
// uma única chamada precisou carregar (é ele que bate no limite e degrada a qualidade).
class Meter {
  calls = 0;
  tokens = 0;
  usd = 0;
  maxContext = 0;
  byAgent: Record<string, number> = {};
  t0 = performance.now();
  add(agent: string, model: string, u: Anthropic.Usage) {
    this.calls++;
    this.tokens += u.input_tokens + u.output_tokens;
    this.usd += (u.input_tokens * PRICES[model].in + u.output_tokens * PRICES[model].out) / 1e6;
    this.maxContext = Math.max(this.maxContext, u.input_tokens);
    this.byAgent[agent] = (this.byAgent[agent] ?? 0) + u.input_tokens + u.output_tokens;
  }
  get ms() {
    return Math.round(performance.now() - this.t0);
  }
}

// =============================================================================
// 1. O corpus: documentos longos com um fato decisivo escondido no meio
// =============================================================================
// O "enchimento" imita documentos reais: muito texto de rotina, e a cláusula
// que importa perdida no meio. É ali que um contexto grande atrapalha.

const FILLER = (topic: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${i + 1}. Cláusula de rotina sobre ${topic}: as partes seguirão os procedimentos usuais de comunicação, registro e conferência, sem alteração em relação ao modelo padrão.`).join("\n");

const SUPPLIERS = ["alfa", "beta", "gama"] as const;
type Supplier = (typeof SUPPLIERS)[number];

const KEY_FACTS: Record<Supplier, { doc: string; fact: string; check: RegExp }[]> = {
  alfa: [
    { doc: "proposta", fact: "O preço mensal é R$ 48.000, o mais alto das propostas recebidas.", check: /48/ },
    { doc: "financeiro", fact: "Lucro líquido de R$ 3,2 milhões em 2025, sem dívidas bancárias.", check: /lucr|sem d[ií]vida|3[,.]2/i },
  ],
  beta: [
    { doc: "proposta", fact: "O preço mensal é R$ 39.000.", check: /39/ },
    { doc: "contrato", fact: "Rescisão antes de 36 meses gera multa de 40% do valor restante do contrato.", check: /40\s?%|multa/i },
  ],
  gama: [
    { doc: "proposta", fact: "O preço mensal é R$ 35.000, o mais baixo.", check: /35/ },
    { doc: "financeiro", fact: "Prejuízo de R$ 1,8 milhão em 2025 e pedido de recuperação judicial em análise.", check: /recupera[cç][aã]o judicial|preju[ií]zo/i },
  ],
};

const DOCS: Record<string, string> = {};
for (const s of SUPPLIERS)
  for (const doc of ["proposta", "contrato", "financeiro"]) {
    const facts = KEY_FACTS[s].filter((f) => f.doc === doc).map((f) => `IMPORTANTE: ${f.fact}`);
    DOCS[`${s}/${doc}`] = `# Fornecedor ${s.toUpperCase()}: ${doc}\n\n${FILLER(doc, 25)}\n${facts.join("\n")}\n${FILLER(doc + " (anexo)", 25)}`;
  }

const TASK =
  "Precisamos escolher um fornecedor de logística (alfa, beta ou gama) para um contrato de 24 meses. " +
  "Recomende um, comparando preço, risco contratual e saúde financeira. Cite os números que sustentam a decisão.";

function factRecall(answer: string) {
  const all = SUPPLIERS.flatMap((s) => KEY_FACTS[s].map((f) => ({ s, ...f })));
  const hits = all.filter((f) => f.check.test(answer));
  return { hits: hits.length, total: all.length, missing: all.filter((f) => !f.check.test(answer)).map((f) => `${f.s}: ${f.fact.slice(0, 40)}…`) };
}

// =============================================================================
// 2. Ferramentas de leitura (com escopo)
// =============================================================================

function readTools(scope: Supplier[]): Anthropic.Tool[] {
  return [
    {
      name: "ler_documento",
      description: `Lê um documento inteiro. Documentos: ${scope.flatMap((s) => ["proposta", "contrato", "financeiro"].map((d) => `${s}/${d}`)).join(", ")}.`,
      strict: true,
      input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    },
  ];
}

function readDoc(id: string, scope: Supplier[]) {
  // O escopo é verificado AQUI: o subagente da beta não lê os documentos da gama,
  // mesmo que peça. Isolamento de contexto também é isolamento de permissão.
  if (!scope.some((s) => id.startsWith(`${s}/`))) throw new Error(`fora do seu escopo: ${id}`);
  const d = DOCS[id];
  if (!d) throw new Error(`não existe: ${id}`);
  return d;
}

async function runLoop(agent: string, model: string, system: string, task: string, tools: Anthropic.Tool[], exec: (c: Anthropic.ToolUseBlock) => Promise<string>, m: Meter, log: (s: string) => void) {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: task }];
  for (let step = 0; step < 12; step++) {
    const msg = await client.messages.create({ model, max_tokens: 8000, output_config: { effort: "low" }, system, tools, messages });
    m.add(agent, model, msg.usage);
    log(`  [${agent}] passo ${step + 1}: ${msg.usage.input_tokens} tokens de entrada`);
    messages.push({ role: "assistant", content: msg.content });
    if (msg.stop_reason !== "tool_use") return text(msg);
    const calls = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const results = await Promise.all(
      calls.map(async (c): Promise<Anthropic.ToolResultBlockParam> => {
        try {
          return { type: "tool_result", tool_use_id: c.id, content: await exec(c) };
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
// 3. Agente único
// =============================================================================

async function single(m: Meter, log: (s: string) => void) {
  return runLoop(
    "unico",
    STRONG,
    "Você analisa fornecedores lendo os documentos. Leia o que precisar. Responda em português, em até 8 frases.",
    TASK,
    readTools([...SUPPLIERS]),
    async (c) => readDoc((c.input as { id: string }).id, [...SUPPLIERS]),
    m,
    log,
  );
}

// =============================================================================
// 4. Supervisor + subagentes ("agents as tools")
// =============================================================================
// Para o supervisor, cada subagente é só uma FERRAMENTA: "analisar_fornecedor".
// Por dentro, essa ferramenta roda um agente inteiro, com contexto novo e vazio,
// que lê os documentos e devolve um resumo. O supervisor nunca vê o texto
// bruto, só os resumos. Três chamadas paralelas = três subagentes ao mesmo tempo.

async function supervisor(m: Meter, log: (s: string) => void, words = Number(process.env.PALAVRAS ?? 120)) {
  const delegate: Anthropic.Tool = {
    name: "analisar_fornecedor",
    description:
      "Delega a análise de UM fornecedor a um analista, que lê todos os documentos dele e devolve um resumo. " +
      "Chame uma vez por fornecedor; pode chamar para vários ao mesmo tempo.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        fornecedor: { type: "string", enum: [...SUPPLIERS] },
        foco: { type: "string", description: "O que o analista deve procurar" },
      },
      required: ["fornecedor", "foco"],
      additionalProperties: false,
    },
  };

  const subagent = async (c: Anthropic.ToolUseBlock) => {
    const { fornecedor, foco } = c.input as { fornecedor: Supplier; foco: string };
    log(`  → subagente ${fornecedor}: "${foco.slice(0, 70)}"`);
    const summary = await runLoop(
      `sub-${fornecedor}`,
      CHEAP,
      // O formato do resumo é o "contrato" entre os agentes. Sem pedir números
      // exatos, o resumo diz "preço competitivo" e o supervisor não tem como comparar.
      `Você é analista de um fornecedor. Leia TODOS os documentos dele e responda ao foco pedido. ` +
        `Devolva no máximo ${words} palavras, com os números exatos (preços, percentuais, valores) e qualquer risco relevante.`,
      `Fornecedor: ${fornecedor}\nFoco: ${foco}`,
      readTools([fornecedor]),
      async (cc) => readDoc((cc.input as { id: string }).id, [fornecedor]),
      m,
      log,
    );
    log(`  ← ${fornecedor}: ${summary.replace(/\n/g, " ").slice(0, 140)}…`);
    return summary;
  };

  return runLoop(
    "supervisor",
    STRONG,
    "Você coordena uma análise de fornecedores. Não lê documentos: delega a analistas, um por fornecedor, e decide com base nos resumos. Responda em português, em até 8 frases.",
    TASK,
    [delegate],
    subagent,
    m,
    log,
  );
}

// =============================================================================
// 5. Comparação
// =============================================================================

async function compare() {
  const runs: [string, (m: Meter) => Promise<string>][] = [
    ["unico", (m) => single(m, () => {})],
    ["supervisor", (m) => supervisor(m, () => {}, 120)],
    ["supervisor-25", (m) => supervisor(m, () => {}, 25)],
  ];
  for (const [name, fn] of runs) {
    const m = new Meter();
    const ans = await fn(m);
    const r = factRecall(ans);
    console.log(
      `${name.padEnd(14)} fatos ${r.hits}/${r.total} | ${String(m.calls).padStart(2)} chamadas | ${String(m.tokens).padStart(6)} tokens | maior contexto ${String(m.maxContext).padStart(6)} | US$ ${m.usd.toFixed(4)} | ${m.ms} ms`,
    );
    if (r.missing.length) console.log(`               faltou: ${r.missing.join(" | ")}`);
  }
}

// =============================================================================
// 6. Handoff: a conversa muda de dono
// =============================================================================
// Diferente do supervisor: aqui não existe "chefe". O agente ativo decide passar
// a conversa para outro, e sai de cena. O próximo herda o HISTÓRICO (o cliente
// não repete nada), mas traz o PRÓPRIO system prompt e as PRÓPRIAS ferramentas.
// É o padrão do OpenAI Swarm / Agents SDK ("handoffs").

type AgentDef = { system: string; tools: Anthropic.Tool[]; run: (name: string, input: any) => string };

const transfer = (targets: string[]): Anthropic.Tool => ({
  name: "transferir",
  description: `Passa a conversa para outro especialista quando o assunto não é seu. Destinos: ${targets.join(", ")}.`,
  strict: true,
  input_schema: {
    type: "object",
    properties: { para: { type: "string", enum: targets }, motivo: { type: "string" } },
    required: ["para", "motivo"],
    additionalProperties: false,
  },
});

const AGENTS: Record<string, AgentDef> = {
  triagem: {
    system: "Você faz a triagem do suporte de um app de entregas. Não resolve nada: identifica o assunto e transfere. Se houver mais de um assunto, transfira para o primeiro.",
    tools: [transfer(["financeiro", "tecnico"])],
    run: () => "",
  },
  financeiro: {
    system:
      "Você é do financeiro. Resolve cobranças: consulte as cobranças e estorne duplicadas. Quando terminar a parte financeira e houver outro assunto pendente, transfira. Responda em português, curto.",
    tools: [
      { name: "cobrancas", description: "Lista as cobranças do cliente atual.", strict: true, input_schema: { type: "object", properties: {}, required: [], additionalProperties: false } },
      {
        name: "estornar",
        description: "Estorna uma cobrança pelo id.",
        strict: true,
        input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
      },
      transfer(["tecnico", "triagem"]),
    ],
    run: (name, input) =>
      name === "cobrancas"
        ? JSON.stringify([{ id: "c1", valor: 59.9, data: "2026-12-01" }, { id: "c2", valor: 59.9, data: "2026-12-01" }])
        : `estorno de ${input.id} feito; cai em até 5 dias úteis`,
  },
  tecnico: {
    system: "Você é do suporte técnico. Resolve problemas do app: consulte o status do serviço e oriente o cliente. Responda em português, curto.",
    tools: [
      { name: "status_app", description: "Status atual dos servidores e a versão mínima do app.", strict: true, input_schema: { type: "object", properties: {}, required: [], additionalProperties: false } },
      transfer(["financeiro", "triagem"]),
    ],
    run: () => JSON.stringify({ servidores: "ok", versao_minima: "4.2.0", obs: "versões abaixo de 4.2.0 fecham ao abrir" }),
  },
};

async function handoff(userMsg: string) {
  const m = new Meter();
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: userMsg }];
  let active = "triagem";
  const handoffs: string[] = [];
  console.log(`👤 ${userMsg}\n`);
  for (let step = 0; step < 12; step++) {
    const a = AGENTS[active];
    const msg = await client.messages.create({ model: STRONG, max_tokens: 8000, output_config: { effort: "low" }, system: a.system, tools: a.tools, messages });
    m.add(active, STRONG, msg.usage);
    messages.push({ role: "assistant", content: msg.content });
    const said = text(msg);
    if (said) console.log(`🤖 [${active}] ${said}`);
    if (msg.stop_reason !== "tool_use") break;

    const calls = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    let next = active;
    const results = calls.map((c): Anthropic.ToolResultBlockParam => {
      if (c.name === "transferir") {
        const { para, motivo } = c.input as { para: string; motivo: string };
        next = para;
        handoffs.push(`${active}→${para}`);
        console.log(`   ⇢ [${active}] transfere para ${para}: ${motivo}`);
        return { type: "tool_result", tool_use_id: c.id, content: `conversa transferida para ${para}` };
      }
      const out = a.run(c.name, c.input);
      console.log(`   · [${active}] ${c.name}(${JSON.stringify(c.input)}) → ${out.slice(0, 90)}`);
      return { type: "tool_result", tool_use_id: c.id, content: out };
    });
    messages.push({ role: "user", content: results });
    // Freio: dois agentes podem ficar passando a bola um para o outro.
    if (handoffs.length > 4) {
      console.log("✗ transferências demais: encaminhar para um humano");
      break;
    }
    active = next;
  }
  console.log(`\ntransferências: ${handoffs.join(", ") || "nenhuma"} | ${m.calls} chamadas | ${m.tokens} tokens`);
  console.log(`tokens por agente: ${JSON.stringify(m.byAgent)}`);
}

// =============================================================================

function corpusDemo() {
  let total = 0;
  for (const [id, d] of Object.entries(DOCS)) {
    total += d.length;
    const pos = d.indexOf("IMPORTANTE");
    console.log(`${id.padEnd(18)} ${String(d.length).padStart(6)} caracteres ≈ ${String(Math.round(d.length / 4)).padStart(5)} tokens${pos >= 0 ? `  | fato-chave na posição ${Math.round((100 * pos) / d.length)}%` : ""}`);
  }
  console.log(`total ≈ ${Math.round(total / 4)} tokens. O agente único carrega tudo isso no MESMO contexto; cada subagente, só 1/3.`);
}

const [cmd, ...rest] = process.argv.slice(2);
const log = console.log;
if (cmd === "unico" || cmd === "supervisor") {
  const m = new Meter();
  const ans = await (cmd === "unico" ? single : supervisor)(m, log);
  const r = factRecall(ans);
  console.log(`\n${ans}\n\nfatos-chave na resposta: ${r.hits}/${r.total}${r.missing.length ? ` (faltou: ${r.missing.join(" | ")})` : ""}`);
  console.log(`${m.calls} chamadas | ${m.tokens} tokens | maior contexto ${m.maxContext} | US$ ${m.usd.toFixed(4)} | ${m.ms} ms`);
  console.log(`tokens por agente: ${JSON.stringify(m.byAgent)}`);
} else if (cmd === "comparar") await compare();
else if (cmd === "handoff") await handoff(rest.join(" ") || "Fui cobrado duas vezes pelo pedido de ontem e agora o app fecha sozinho quando abro.");
else if (cmd === "corpus") corpusDemo();
else console.log("uso: npm run unico|supervisor|comparar|handoff|corpus");
