// =============================================================================
// prod.ts — Tópico 9: Produção (custo, latência e confiabilidade)
//
// Um assistente de suporte que responde com base num manual longo. Quatro
// demonstrações, cada uma é uma alavanca que você usa em produção:
//
//   npm run cache                  # prompt caching: mesmo manual, 3 perguntas, com e sem cache
//   npm run cache -- --quebrado    # um timestamp no início do prompt: o cache nunca acerta
//   npm run route -- "pergunta"    # escolher o modelo pela tarefa + orçamento por usuário
//   npm run falha                  # retry com backoff + modelo reserva quando o principal falha
//   npm run batch                  # Batch API: 50% mais barato, resposta em minutos/horas
//   npm run batch -- msgbatch_...  # continua acompanhando um batch já enviado
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";

const STRONG = "claude-opus-5-5"; // para o que exige raciocínio
const CHEAP = "claude-haiku-5-5"; // para classificar, extrair, respostas diretas

// US$ por 1 milhão de tokens (nov/2026). Confira em platform.claude.com/docs/en/about-claude/pricing.
// Ler do cache custa uma fração da entrada normal; escrever no cache custa um pouco mais (1,25x).
const PRICES: Record<string, { in: number; out: number; cacheWrite: number; cacheRead: number }> = {
  [STRONG]: { in: 4, out: 20, cacheWrite: 5, cacheRead: 0.2 },
  [CHEAP]: { in: 0.1, out: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
};

// Quanto custou uma resposta, a partir do `usage` que a API devolve.
// input_tokens conta SÓ a parte que não veio do cache.
function cost(model: string, u: Anthropic.Usage, batch = false): number {
  const p = PRICES[model];
  const usd =
    (u.input_tokens * p.in +
      (u.cache_creation_input_tokens ?? 0) * p.cacheWrite +
      (u.cache_read_input_tokens ?? 0) * p.cacheRead +
      u.output_tokens * p.out) /
    1_000_000;
  return batch ? usd / 2 : usd; // Batch API: metade do preço
}
const usd = (n: number) => `US$ ${n.toFixed(5)}`;

// =============================================================================
// O contexto fixo: um manual longo, igual em toda pergunta
// =============================================================================
// É o caso ideal para cache: milhares de tokens que se repetem, e só a pergunta muda.

const MANUAL = `# Manual de suporte da Loja Exemplo

## Trocas e devoluções
- O cliente pode devolver qualquer produto em até 7 dias corridos após o recebimento, sem precisar explicar o motivo (direito de arrependimento).
- Depois de 7 dias e até 30 dias, a troca só é aceita se o produto tiver defeito. O cliente deve enviar foto ou vídeo do defeito.
- Produtos personalizados (gravação, tamanho sob medida) não têm troca por arrependimento, só por defeito.
- O frete da devolução é grátis quando o motivo é defeito ou erro nosso. Por arrependimento, o primeiro envio de volta também é grátis; a partir do segundo pedido de troca do mesmo item, o cliente paga.
- O reembolso é feito no mesmo meio de pagamento. Cartão: estorno em até 2 faturas. Pix: em até 5 dias úteis depois que o produto chega no nosso centro de distribuição.
- Produto devolvido sem a embalagem original é aceito, mas passa por análise de até 3 dias úteis.

## Frete e entrega
- Frete grátis para compras acima de R$ 299 nas regiões Sul e Sudeste, e acima de R$ 399 nas demais regiões.
- Prazo padrão: 3 a 7 dias úteis para capitais e 5 a 12 dias úteis para o interior. O prazo começa a contar depois da aprovação do pagamento.
- Entrega expressa (1 a 2 dias úteis) só existe para capitais do Sudeste e custa R$ 39,90 fixo.
- Se a transportadora fizer 3 tentativas de entrega sem sucesso, o pedido volta para o centro de distribuição e o cliente pode escolher reenviar (pagando novo frete) ou receber o reembolso.
- Pedido marcado como entregue mas não recebido: o cliente deve abrir chamado em até 48 horas. Nós abrimos investigação com a transportadora, que leva até 10 dias úteis.
- Não entregamos em caixa postal nem fora do Brasil.

## Pagamentos
- Aceitamos cartão de crédito (até 10x sem juros acima de R$ 500; até 3x sem juros abaixo disso), Pix (5% de desconto) e boleto (vence em 3 dias úteis).
- Pedidos no boleto ficam reservados até o vencimento. Boleto não pago cancela o pedido automaticamente, sem multa.
- Pagamento recusado no cartão: orientar o cliente a falar com o banco emissor. Nós não temos acesso ao motivo da recusa.
- Cobrança em dobro: verificar se não é a pré-autorização do cartão, que some em até 5 dias úteis. Se forem duas cobranças confirmadas, abrir chamado para o financeiro com o número do pedido.
- Não aceitamos pagamento dividido em dois cartões.

## Conta e cadastro
- O cliente pode mudar e-mail e telefone no próprio site. CPF não pode ser alterado; se estiver errado, é preciso criar outra conta.
- Senha esquecida: link de redefinição vale por 30 minutos. Depois de 5 tentativas erradas, a conta fica bloqueada por 15 minutos.
- Pedido de exclusão de conta e dados (LGPD): concluído em até 15 dias. Pedidos em andamento precisam ser finalizados antes.
- Nunca peça senha, código de verificação ou número completo do cartão ao cliente, em nenhuma situação.

## Garantia
- Todos os produtos têm 90 dias de garantia legal. Eletrônicos têm mais 12 meses de garantia do fabricante.
- Na garantia do fabricante, o cliente fala direto com a assistência técnica autorizada. Nós passamos o contato, mas não intermediamos o conserto.
- Defeito causado por mau uso (queda, líquido, instalação errada) não é coberto.

## Cupons e promoções
- Só um cupom por pedido. Cupons não valem para produtos já em promoção, a não ser que o cupom diga o contrário.
- Cupom de primeira compra: 10% de desconto, limite de R$ 50, só no primeiro pedido do CPF.
- Se o preço baixar em até 7 dias depois da compra, não devolvemos a diferença.
- Cupom expirado não pode ser reativado pelo atendimento.

## Tom do atendimento
- Responda em português, de forma curta e direta, em no máximo 4 frases.
- Se a resposta não estiver neste manual, diga que vai encaminhar para um especialista. Não invente prazos ou valores.
- Quando houver valor ou prazo, diga o número exato do manual.`;

const QUESTIONS = [
  "Comprei há 10 dias e me arrependi. Posso devolver?",
  "Paguei com Pix e devolvi o produto. Quando recebo o dinheiro?",
  "Fui cobrado duas vezes no cartão, o que faço?",
];

// =============================================================================
// DEMO 1 — Prompt caching
// =============================================================================
// O cache guarda o INÍCIO do prompt (o prefixo). Se a próxima requisição começar
// exatamente igual, byte por byte, essa parte é lida do cache: mais barata e mais rápida.
// Ordem do prefixo: tools → system → messages. O que muda (a pergunta) vai no fim.

async function cacheDemo(broken: boolean) {
  const client = new Anthropic();

  async function ask(question: string, useCache: boolean) {
    // O erro clássico: algo que muda a cada chamada no INÍCIO do prompt.
    // Um timestamp, um id de requisição, o nome do usuário... e o cache nunca acerta.
    const prefix = broken ? `Agora: ${new Date().toISOString()}\n\n` : "";
    const system: Anthropic.TextBlockParam[] = [
      {
        type: "text",
        text: prefix + MANUAL,
        // O marcador diz: "guarde tudo até aqui". Sem ele, nada é guardado.
        ...(useCache ? { cache_control: { type: "ephemeral" as const } } : {}),
      },
    ];
    const t0 = performance.now();
    const msg = await client.messages.create({
      model: STRONG,
      max_tokens: 16000,
      output_config: { effort: "low" },
      system,
      messages: [{ role: "user", content: question }],
    });
    const u = msg.usage;
    const ms = Math.round(performance.now() - t0);
    console.log(
      `  in ${String(u.input_tokens).padStart(5)} | grava cache ${String(u.cache_creation_input_tokens ?? 0).padStart(5)}` +
        ` | lê cache ${String(u.cache_read_input_tokens ?? 0).padStart(5)} | out ${String(u.output_tokens).padStart(4)}` +
        ` | ${String(ms).padStart(5)} ms | ${usd(cost(STRONG, u))}`,
    );
    return { usd: cost(STRONG, u), ms };
  }

  const totals: Record<string, { usd: number; ms: number }> = {};
  for (const useCache of [false, true]) {
    const label = useCache ? (broken ? "com cache (prefixo quebrado)" : "com cache") : "sem cache";
    console.log(`\n${label}:`);
    totals[label] = { usd: 0, ms: 0 };
    for (const q of QUESTIONS) {
      const r = await ask(q, useCache);
      totals[label].usd += r.usd;
      totals[label].ms += r.ms;
    }
  }
  console.log();
  for (const [label, t] of Object.entries(totals)) console.log(`${label.padEnd(30)} total ${usd(t.usd)} | ${t.ms} ms`);
  console.log("\nA 1ª chamada com cache GRAVA (custa um pouco mais). As seguintes LEEM (custam bem menos).");
  console.log("O cache dura ~5 min sem uso. Rode de novo logo em seguida: até a 1ª pergunta acerta o cache.");
}

// =============================================================================
// DEMO 2 — Escolher o modelo pela tarefa + orçamento por usuário
// =============================================================================
// Nem toda pergunta precisa do modelo mais caro. Um modelo barato classifica a
// pergunta (custa quase nada) e decide quem responde.
// Antes de responder, conferimos o orçamento do usuário. Depois, somamos o gasto real.

const Route = z.object({
  motivo: z.string(),
  nivel: z.enum(["simples", "complexa"]),
});

const SPENDING_FILE = "gastos.json";
const DAILY_LIMIT_USD = 0.05; // por usuário, por dia

function loadSpending(): Record<string, number> {
  return existsSync(SPENDING_FILE) ? JSON.parse(readFileSync(SPENDING_FILE, "utf8")) : {};
}

async function routeDemo(question: string) {
  const client = new Anthropic();
  const user = process.env.USUARIO ?? "ana";
  const key = `${user}:${new Date().toISOString().slice(0, 10)}`; // um orçamento por dia
  const spending = loadSpending();
  const spent = spending[key] ?? 0;

  // 1. Classificar com o modelo barato.
  const r = await client.messages.parse({
    model: CHEAP,
    max_tokens: 2000,
    output_config: { effort: "low", format: zodOutputFormat(Route) },
    system:
      "Classifique a pergunta de um cliente de loja online. " +
      "'simples': a resposta é um fato direto do manual (prazo, valor, regra). " +
      "'complexa': combina várias regras, tem exceções, conflito ou cliente irritado.",
    messages: [{ role: "user", content: question }],
  });
  const route = r.parsed_output ?? { nivel: "complexa" as const, motivo: "classificador não respondeu: vai no modelo forte" };
  const classifyCost = cost(CHEAP, r.usage);
  const model = route.nivel === "simples" ? CHEAP : STRONG;
  console.log(`classificação (${CHEAP}): ${route.nivel}: ${route.motivo}  [${usd(classifyCost)}]`);

  // 2. Estimar o custo ANTES de mandar, contando os tokens de entrada.
  const params = {
    model,
    system: MANUAL,
    messages: [{ role: "user" as const, content: question }],
  };
  const { input_tokens } = await client.messages.countTokens(params);
  const estimate = (input_tokens * PRICES[model].in) / 1_000_000; // só a entrada; a saída ainda não sabemos
  console.log(`orçamento de ${user} hoje: gastou ${usd(spent)} de ${usd(DAILY_LIMIT_USD)} | esta pergunta: ~${usd(estimate)} de entrada`);
  if (spent + estimate > DAILY_LIMIT_USD) {
    // A classificação já foi paga: ela entra na conta mesmo sem resposta.
    spending[key] = spent + classifyCost;
    writeFileSync(SPENDING_FILE, JSON.stringify(spending, null, 2));
    console.log("\n⛔ orçamento diário estourado. Em produção: avise o usuário, ou caia para um modelo mais barato.");
    return;
  }

  // 3. Responder com o modelo escolhido.
  const msg = await client.messages.create({
    ...params,
    max_tokens: 16000,
    output_config: { effort: model === STRONG ? "high" : "low" },
  });
  const answerCost = cost(model, msg.usage);
  spending[key] = spent + classifyCost + answerCost;
  writeFileSync(SPENDING_FILE, JSON.stringify(spending, null, 2));

  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  console.log(`\nrespondido por ${model}:\n${text}\n`);
  console.log(`custo: classificar ${usd(classifyCost)} + responder ${usd(answerCost)} = ${usd(classifyCost + answerCost)}`);
  const ifStrong = cost(STRONG, msg.usage);
  if (model === CHEAP) console.log(`(os mesmos tokens no ${STRONG} custariam ${usd(ifStrong)})`);
}

// =============================================================================
// DEMO 3 — Retry com backoff e modelo reserva
// =============================================================================
// A API falha às vezes: 429 (muitas requisições), 529 (sobrecarregada), 500, rede.
// Esses erros são passageiros: tentar de novo, esperando um pouco mais a cada vez, resolve.
// Erros 400/401/404 NÃO são passageiros: tentar de novo dá o mesmo erro.
//
// O SDK já faz retry sozinho (maxRetries: 2 por padrão). Aqui desligamos isso
// para ver a lógica por dentro.

function isRetryable(err: unknown): boolean {
  if (err instanceof Anthropic.APIConnectionError) return true; // rede ou timeout (vem antes: é subclasse de APIError)
  if (err instanceof Anthropic.RateLimitError) return true; // 429
  if (err instanceof Anthropic.APIError) return (err.status ?? 0) >= 500; // 500, 529...
  return false;
}

async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRetryable(err) || i >= attempts) throw err;
      // Se a API disser quanto esperar (retry-after), obedeça. Senão: 0,5s, 1s, 2s... + um sorteio.
      // O sorteio (jitter) evita que mil clientes que falharam juntos tentem de novo juntos.
      const retryAfter = err instanceof Anthropic.APIError ? Number(err.headers?.get("retry-after")) : NaN;
      const wait = retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** (i - 1) + Math.random() * 250;
      console.log(`  ${label}: tentativa ${i} falhou (${(err as Error).constructor.name}). Nova tentativa em ${Math.round(wait)} ms`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

async function fallbackDemo() {
  // Para simular uma falha de verdade, o modelo principal tem timeout de 1 ms: sempre estoura.
  const chain = [
    { model: STRONG, client: new Anthropic({ maxRetries: 0, timeout: 1 }) },
    { model: CHEAP, client: new Anthropic({ maxRetries: 0, timeout: 30_000 }) },
  ];
  const question = QUESTIONS[0];

  for (const { model, client } of chain) {
    try {
      const msg = await withRetry(model, () =>
        client.messages.create({
          model,
          max_tokens: 16000,
          output_config: { effort: "low" },
          system: MANUAL,
          messages: [{ role: "user", content: question }],
        }),
      );
      const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      console.log(`\n✓ respondido por ${model}:\n${text}`);
      return;
    } catch (err) {
      console.log(`✗ ${model} desistiu (${(err as Error).message}). Indo para o próximo modelo.\n`);
    }
  }
  console.log("todos os modelos falharam: mostre um erro amigável para o usuário");
}

// =============================================================================
// DEMO 4 — Batch API
// =============================================================================
// Para o que não tem ninguém esperando: rodar evals, classificar 10 mil tickets,
// gerar resumos noturnos. Você envia tudo de uma vez e busca o resultado depois.
// Custa metade. O resultado chega em minutos (até 24h no pior caso).

async function batchDemo(existingId?: string) {
  const client = new Anthropic();
  let id = existingId;
  if (!id) {
    const batch = await client.messages.batches.create({
      requests: QUESTIONS.map((q, i) => ({
        custom_id: `pergunta-${i + 1}`,
        params: {
          model: STRONG,
          max_tokens: 16000,
          output_config: { effort: "low" },
          system: [{ type: "text", text: MANUAL, cache_control: { type: "ephemeral" } }], // cache também vale no batch
          messages: [{ role: "user", content: q }],
        },
      })),
    });
    id = batch.id;
    console.log(`batch enviado: ${id}\n(se cansar de esperar: Ctrl+C e depois "npm run batch -- ${id}")\n`);
  }

  for (;;) {
    const b = await client.messages.batches.retrieve(id);
    if (b.processing_status === "ended") break;
    console.log(`${new Date().toLocaleTimeString()} ${b.processing_status}: ${b.request_counts.processing} processando`);
    await new Promise((r) => setTimeout(r, 20_000));
  }

  // Os resultados chegam em QUALQUER ordem: use o custom_id, nunca a posição.
  let total = 0;
  for await (const r of await client.messages.batches.results(id)) {
    if (r.result.type !== "succeeded") {
      console.log(`✗ ${r.custom_id}: ${r.result.type}`);
      continue;
    }
    const m = r.result.message;
    total += cost(STRONG, m.usage, true);
    const text = m.content.map((b) => (b.type === "text" ? b.text : "")).join("").replace(/\s+/g, " ");
    console.log(`✓ ${r.custom_id}: ${text.slice(0, 160)}`);
  }
  console.log(`\ncusto total com 50% de desconto: ${usd(total)}`);
}

// =============================================================================
// Linha de comando
// =============================================================================

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "cache") await cacheDemo(rest.includes("--quebrado"));
else if (cmd === "route" && rest.length) await routeDemo(rest.join(" "));
else if (cmd === "falha") await fallbackDemo();
else if (cmd === "batch") await batchDemo(rest[0]);
else console.log('uso: npm run cache [-- --quebrado] | npm run route -- "pergunta" | npm run falha | npm run batch [-- <id>]');
