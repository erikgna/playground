// =============================================================================
// retrieval.ts — Tópico 10: Qualidade da busca (RAG além do básico)
//
// No tópico 4 a busca era só por vetores. Aqui comparamos 5 jeitos de buscar,
// MEDINDO cada um com perguntas que já sabemos qual documento deveria achar:
//
//   bm25       busca por palavras (como um Ctrl+F esperto)
//   vetor      busca por significado (embeddings, como no tópico 4)
//   hibrido    junta as duas listas (Reciprocal Rank Fusion)
//   +reescrita o Claude reescreve a pergunta de 3 jeitos, e buscamos todos
//   +rerank    o Claude lê os 8 primeiros e reordena pelo que responde a pergunta
//
// Os embeddings vêm do Ollama (nomic-embed-text), como no tópico 4.
//
//   npm run eval                         # tabela com recall@3, MRR e acerto no 1º de cada método
//   npm run eval -- --sem-llm            # só bm25, vetor e híbrido (grátis, sem chave da API)
//   npm run search -- "deu ERR-4021"     # os 3 primeiros de cada método, lado a lado
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";

const MODEL = "claude-opus-5-5";
const EMBED_MODEL = "nomic-embed-text";
const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const EMBED_CACHE = "embeddings.json";
const K = 3; // quantos documentos vão para o prompt no final
const RERANK_CANDIDATES = 8; // quantos o reranker lê

// =============================================================================
// A base de conhecimento: artigos de ajuda de um app fictício
// =============================================================================
// Cada artigo é curto, então cada um é um chunk. Repare que alguns usam palavras
// diferentes das que o cliente usaria ("aparelho" em vez de "celular").

type Doc = { id: string; titulo: string; texto: string };

const DOCS: Doc[] = [
  { id: "kb-01", titulo: "Erro ERR-4021 ao exportar relatório", texto: "O erro ERR-4021 aparece quando o relatório tem mais de 50 mil linhas. Filtre por um período menor ou agende a exportação, que chega por e-mail em formato CSV compactado." },
  { id: "kb-02", titulo: "Exportação de planilhas está lenta", texto: "Exportar para Excel pode levar alguns minutos em horários de pico. A exportação continua rodando mesmo se você fechar a aba; o arquivo fica disponível em Downloads." },
  { id: "kb-03", titulo: "Redefinir senha", texto: "Na tela de login, clique em 'Esqueci a senha'. O link de redefinição vale por 30 minutos. Depois de 5 tentativas erradas a conta fica bloqueada por 15 minutos." },
  { id: "kb-04", titulo: "Entrar com Google ou Microsoft (SSO)", texto: "Contas do plano Empresa podem entrar com Google Workspace ou Microsoft Entra. O administrador ativa o SSO em Configurações > Segurança." },
  { id: "kb-05", titulo: "Verificação em duas etapas", texto: "Se você perdeu o aparelho com o app autenticador, use um dos códigos de recuperação gerados na ativação. Sem os códigos, o administrador da conta pode desativar a verificação para você." },
  { id: "kb-06", titulo: "Cancelar assinatura", texto: "Em Faturamento > Plano, clique em Encerrar assinatura. O acesso continua até o fim do ciclo pago. Cancelamentos nos primeiros 7 dias recebem reembolso integral." },
  { id: "kb-07", titulo: "Mudar de plano", texto: "Upgrade vale na hora e a diferença é cobrada proporcionalmente. Downgrade vale no próximo ciclo. Recursos do plano maior ficam somente leitura depois do downgrade." },
  { id: "kb-08", titulo: "Nota fiscal", texto: "A nota fiscal é emitida até o dia 5 do mês seguinte ao pagamento e fica em Faturamento > Notas. Para mudar CNPJ ou razão social, altere os dados antes do dia 1." },
  { id: "kb-09", titulo: "Cartão recusado", texto: "Quando a cobrança é recusada, tentamos de novo automaticamente por 3 dias. Depois disso a conta é suspensa até que um novo cartão seja cadastrado em Faturamento." },
  { id: "kb-10", titulo: "Convidar pessoas para a equipe", texto: "Em Equipe > Convidar, informe o e-mail. O plano Básico permite 3 pessoas; o Pro, 20; o Empresa, ilimitado. Convites expiram em 7 dias." },
  { id: "kb-11", titulo: "Papéis e permissões", texto: "Há três papéis: administrador (tudo), editor (cria e altera relatórios) e leitor (só visualiza). Altere o papel de alguém em Equipe, no menu ao lado do nome." },
  { id: "kb-12", titulo: "Webhooks", texto: "Cadastre a URL em Integrações > Webhooks. Cada envio traz o cabeçalho X-Assinatura, um HMAC-SHA256 do corpo com o seu segredo. Falhas são reenviadas até 5 vezes." },
  { id: "kb-13", titulo: "Limites de uso da API", texto: "A API aceita 100 requisições por minuto por chave. Acima disso ela responde 429 com o cabeçalho Retry-After dizendo quantos segundos esperar." },
  { id: "kb-14", titulo: "Excluir conta e dados (LGPD)", texto: "O dono da conta pode pedir a exclusão definitiva em Configurações > Privacidade. Todos os dados são apagados em até 30 dias, inclusive backups." },
  { id: "kb-15", titulo: "Integração com Slack", texto: "Conecte em Integrações > Slack e escolha o canal. Você recebe um aviso quando um relatório agendado termina ou quando um alerta dispara." },
  { id: "kb-16", titulo: "Fuso horário dos relatórios", texto: "Os dados são guardados em UTC. Para ver no seu fuso, ajuste em Preferências > Fuso horário; relatórios antigos são recalculados na hora." },
];

// =============================================================================
// O eval da busca: pergunta → quais documentos DEVERIAM aparecer
// =============================================================================
// Isto é o tópico 8 aplicado só à busca. Se o documento certo não chega no prompt,
// nenhum prompt bom salva a resposta. Medir a busca separado mostra ONDE está o erro.

const CASES: { pergunta: string; relevantes: string[] }[] = [
  { pergunta: "deu ERR-4021", relevantes: ["kb-01"] },
  { pergunta: "esqueci minha senha", relevantes: ["kb-03"] },
  { pergunta: "perdi o celular e não consigo entrar", relevantes: ["kb-05"] },
  { pergunta: "quero parar de pagar", relevantes: ["kb-06"] },
  { pergunta: "como recebo meu dinheiro de volta?", relevantes: ["kb-06"] },
  { pergunta: "o pagamento não passou", relevantes: ["kb-09"] },
  { pergunta: "a API está devolvendo 429", relevantes: ["kb-13"] },
  { pergunta: "meu relatório mostra o horário errado", relevantes: ["kb-16"] },
  { pergunta: "quero apagar todos os meus dados", relevantes: ["kb-14"] },
  { pergunta: "dar acesso só de leitura para um colega", relevantes: ["kb-11", "kb-10"] },
  { pergunta: "como validar se o webhook veio de vocês?", relevantes: ["kb-12"] },
  { pergunta: "planilha com muitas linhas não baixa", relevantes: ["kb-01"] },
];

type Ranked = { id: string; score: number }[];

// =============================================================================
// MÉTODO 1 — BM25: busca por palavras
// =============================================================================
// Conta quantas palavras da pergunta aparecem no documento, com dois ajustes:
//   - palavra rara vale mais (IDF): "ERR-4021" pesa muito mais que "erro"
//   - documento longo não ganha só por ser longo (normaliza pelo tamanho)
// Ótimo para códigos, nomes e termos exatos. Péssimo para sinônimos.

const STOPWORDS = new Set("a o as os de da do das dos e em no na nos nas um uma para por com que se meu minha me eu ao é".split(" "));

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "") // "não" e "nao" viram a mesma palavra
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !STOPWORDS.has(t));
}

const docTokens = DOCS.map((d) => tokenize(`${d.titulo} ${d.texto}`));
const avgLen = docTokens.reduce((a, t) => a + t.length, 0) / DOCS.length;
const docFreq = new Map<string, number>(); // em quantos documentos cada palavra aparece
for (const tokens of docTokens) for (const t of new Set(tokens)) docFreq.set(t, (docFreq.get(t) ?? 0) + 1);

function bm25(query: string, k1 = 1.2, b = 0.75): Ranked {
  const q = tokenize(query);
  return DOCS.map((d, i) => {
    const tokens = docTokens[i];
    let score = 0;
    for (const term of q) {
      const tf = tokens.filter((t) => t === term).length;
      if (!tf) continue;
      const n = docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (DOCS.length - n + 0.5) / (n + 0.5));
      score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * tokens.length) / avgLen));
    }
    return { id: d.id, score };
  })
    .filter((r) => r.score > 0) // BM25 só acha o que tem pelo menos uma palavra em comum
    .sort((x, y) => y.score - x.score);
}

// =============================================================================
// MÉTODO 2 — Vetores: busca por significado (igual ao tópico 4)
// =============================================================================

const embedCache: Record<string, number[]> = existsSync(EMBED_CACHE) ? JSON.parse(readFileSync(EMBED_CACHE, "utf8")) : {};

async function embed(texts: string[]): Promise<number[][]> {
  const key = (t: string) => createHash("sha1").update(t).digest("hex");
  const missing = texts.filter((t) => !embedCache[key(t)]);
  if (missing.length) {
    const res = await fetch(`${OLLAMA_URL}/api/embed`, { method: "POST", body: JSON.stringify({ model: EMBED_MODEL, input: missing }) });
    if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()} (rodou "ollama pull ${EMBED_MODEL}"?)`);
    const { embeddings } = (await res.json()) as { embeddings: number[][] };
    missing.forEach((t, i) => (embedCache[key(t)] = embeddings[i]));
    writeFileSync(EMBED_CACHE, JSON.stringify(embedCache));
  }
  return texts.map((t) => embedCache[key(t)]);
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

async function vector(query: string): Promise<Ranked> {
  const docVecs = await embed(DOCS.map((d) => `search_document: ${d.titulo}\n${d.texto}`));
  const [q] = await embed([`search_query: ${query}`]);
  return DOCS.map((d, i) => ({ id: d.id, score: cosine(q, docVecs[i]) })).sort((x, y) => y.score - x.score);
}

// =============================================================================
// MÉTODO 3 — Híbrido: Reciprocal Rank Fusion (RRF)
// =============================================================================
// Como juntar duas listas se os scores não são comparáveis (BM25 vai de 0 a ~10,
// cosseno de 0 a 1)? Ignore o score e use só a POSIÇÃO:
//   pontos = soma de 1 / (60 + posição) em cada lista
// Quem aparece bem nas duas listas sobe. O 60 suaviza: o 1º não domina tudo.

function rrf(lists: Ranked[], k = 60): Ranked {
  const points = new Map<string, number>();
  for (const list of lists) list.forEach((r, pos) => points.set(r.id, (points.get(r.id) ?? 0) + 1 / (k + pos + 1)));
  return [...points].map(([id, score]) => ({ id, score })).sort((x, y) => y.score - x.score);
}

async function hybrid(query: string): Promise<Ranked> {
  return rrf([bm25(query), await vector(query)]);
}

// =============================================================================
// MÉTODO 4 — Reescrever a pergunta
// =============================================================================
// O cliente escreve "quero parar de pagar"; o artigo diz "cancelar assinatura".
// O Claude gera versões da pergunta com outras palavras, buscamos todas e juntamos com RRF.
// Custa uma chamada a mais ANTES da busca (latência!).

// Criado só quando precisa: o modo --sem-llm roda sem chave da API.
let anthropic: Anthropic | undefined;
const client = () => (anthropic ??= new Anthropic());
let llmCalls = 0;

const Rewrites = z.object({ versoes: z.array(z.string()) });

async function rewrite(query: string): Promise<string[]> {
  llmCalls++;
  const r = await client().messages.parse({
    model: MODEL,
    max_tokens: 2000,
    output_config: { effort: "low", format: zodOutputFormat(Rewrites) },
    system:
      "Você ajuda a buscar artigos na central de ajuda de um app de relatórios (planos, faturamento, login, equipe, integrações, API). " +
      "Reescreva a pergunta do cliente de 3 jeitos diferentes, usando os termos que um artigo de ajuda usaria. " +
      "Não responda a pergunta.",
    messages: [{ role: "user", content: query }],
  });
  return r.parsed_output?.versoes.slice(0, 3) ?? [];
}

async function hybridRewrite(query: string): Promise<Ranked> {
  const queries = [query, ...(await rewrite(query))];
  return rrf(await Promise.all(queries.map(hybrid)));
}

// =============================================================================
// MÉTODO 5 — Reranking
// =============================================================================
// A busca é rápida mas rasa: compara a pergunta com cada documento de longe.
// O reranker LÊ a pergunta junto com cada candidato e julga se responde.
// Só dá para fazer com poucos candidatos, então: busca larga (8) → reranker → os 3 melhores.
// Em produção é comum usar um modelo de rerank dedicado (Cohere, Voyage) ou um modelo barato.

const Scores = z.object({
  avaliacoes: z.array(z.object({ id: z.string(), relevancia: z.number().describe("0 = não ajuda, 3 = responde a pergunta") })),
});

async function hybridRerank(query: string): Promise<Ranked> {
  const candidates = (await hybrid(query)).slice(0, RERANK_CANDIDATES);
  const byId = new Map(DOCS.map((d) => [d.id, d]));
  const list = candidates.map((c) => `<doc id="${c.id}">\n${byId.get(c.id)!.titulo}\n${byId.get(c.id)!.texto}\n</doc>`).join("\n");
  llmCalls++;
  const r = await client().messages.parse({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(Scores) },
    system: "Dê uma nota de 0 a 3 para cada documento: o quanto ele ajuda a responder a pergunta do cliente. Avalie todos.",
    messages: [{ role: "user", content: `<pergunta>${query}</pergunta>\n\n${list}` }],
  });
  const scores = new Map((r.parsed_output?.avaliacoes ?? []).map((a) => [a.id, a.relevancia]));
  // Empate na nota: mantém a ordem da busca original.
  return candidates
    .map((c, pos) => ({ id: c.id, score: (scores.get(c.id) ?? 0) - pos / 100 }))
    .sort((x, y) => y.score - x.score);
}

// =============================================================================
// As métricas
// =============================================================================
//   recall@3   dos documentos relevantes, quantos estão no top 3?  (o que chega no prompt)
//   MRR        1 / posição do primeiro relevante. 1º = 1, 2º = 0,5, 3º = 0,33...
//   acerto@1   o primeiro resultado é relevante?

function metrics(ranked: Ranked, relevant: string[]) {
  const ids = ranked.map((r) => r.id);
  const top = ids.slice(0, K);
  const first = ids.findIndex((id) => relevant.includes(id));
  return {
    recall: relevant.filter((id) => top.includes(id)).length / relevant.length,
    mrr: first === -1 ? 0 : 1 / (first + 1),
    hit1: relevant.includes(ids[0]) ? 1 : 0,
  };
}

const METHODS: Record<string, { fn: (q: string) => Promise<Ranked>; llm: boolean }> = {
  bm25: { fn: async (q) => bm25(q), llm: false },
  vetor: { fn: vector, llm: false },
  hibrido: { fn: hybrid, llm: false },
  "+reescrita": { fn: hybridRewrite, llm: true },
  "+rerank": { fn: hybridRerank, llm: true },
};

async function runEval(withLlm: boolean) {
  const names = Object.keys(METHODS).filter((m) => withLlm || !METHODS[m].llm);
  const misses: Record<string, string[]> = {};
  console.log(`${CASES.length} perguntas | top ${K} vai para o prompt\n`);
  console.log(`${"método".padEnd(12)} recall@${K}  MRR    acerto@1  tempo`);

  for (const name of names) {
    const t0 = performance.now();
    const rows: ReturnType<typeof metrics>[] = [];
    misses[name] = [];
    for (const c of CASES) {
      const m = metrics(await METHODS[name].fn(c.pergunta), c.relevantes);
      rows.push(m);
      if (m.recall < 1) misses[name].push(c.pergunta);
    }
    const avg = (k: "recall" | "mrr" | "hit1") => (rows.reduce((a, r) => a + r[k], 0) / rows.length).toFixed(2);
    const ms = Math.round(performance.now() - t0);
    console.log(`${name.padEnd(12)} ${avg("recall").padEnd(10)} ${avg("mrr").padEnd(6)} ${avg("hit1").padEnd(9)} ${ms} ms`);
  }

  console.log(`\nperguntas em que o documento certo NÃO chegou no top ${K}:`);
  for (const name of names) console.log(`  ${name.padEnd(12)} ${misses[name].map((q) => `"${q}"`).join(", ") || "nenhuma"}`);
  if (llmCalls) console.log(`\n${llmCalls} chamadas ao Claude (reescrita + rerank)`);
}

async function search(query: string, withLlm: boolean) {
  const byId = new Map(DOCS.map((d) => [d.id, d.titulo]));
  for (const [name, m] of Object.entries(METHODS)) {
    if (m.llm && !withLlm) continue;
    const top = (await m.fn(query)).slice(0, K);
    console.log(`${name.padEnd(12)} ${top.map((r) => `${r.id} ${byId.get(r.id)}`).join("  |  ") || "(nada)"}`);
  }
}

const args = process.argv.slice(2);
const withLlm = !args.includes("--sem-llm");
const [cmd, ...rest] = args.filter((a) => a !== "--sem-llm");
if (cmd === "eval") await runEval(withLlm);
else if (cmd === "search" && rest.length) await search(rest.join(" "), withLlm);
else console.log('uso: npm run eval [-- --sem-llm] | npm run search -- "pergunta" [--sem-llm]');
