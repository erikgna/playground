// =============================================================================
// docs.ts — Tópico 15: Documentos e multimodal (PDF, imagem)
//
// A feature de LLM mais comum em empresa: tirar dados de documentos (faturas,
// contratos, comprovantes). Este arquivo gera 5 faturas em PDF com o gabarito,
// e mede o que muda entre mandar o PDF inteiro ou só o texto extraído, a
// resolução de uma imagem, citações por página e extração em lote.
//
//   npm run gerar                 # cria notas/*.pdf e notas/gabarito.json (sem API)
//   npm run extrair               # PDF direto vs texto extraído: acerto por campo × tokens × custo
//   npm run imagem                # a mesma fatura como imagem em 4 resoluções: tokens × acerto
//   npm run citar -- "pergunta"   # resposta com citação da página do PDF
//   npm run lote                  # todas as faturas pelo Batch API (50% mais barato)
//   npm run lote -- msgbatch_...  # continua acompanhando um lote já enviado
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import sharp from "sharp";
import { extractText } from "unpdf";
import { z } from "zod";

const MODEL = process.env.MODELO ?? "claude-opus-5-5";
const DIR = "notas";

// US$ por 1 milhão de tokens (nov/2026). Imagens e páginas de PDF contam como tokens de ENTRADA.
const PRICES: Record<string, { in: number; out: number }> = {
  "claude-opus-5-5": { in: 4, out: 20 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
};
const cost = (u: Anthropic.Usage, batch = false) => {
  const p = PRICES[MODEL] ?? PRICES["claude-opus-5-5"];
  const usd = (u.input_tokens * p.in + u.output_tokens * p.out) / 1_000_000;
  return batch ? usd / 2 : usd;
};
const usd = (n: number) => `US$ ${n.toFixed(5)}`;

// =============================================================================
// PARTE 1 — As faturas e o gabarito
// =============================================================================
// Cada uma testa um problema real de documento:
//   simples        → o caso fácil
//   colunas        → o PDF foi "desenhado" fora da ordem de leitura: o texto extraído sai embaralhado
//   total-no-topo  → o total está num quadro no alto, antes dos itens, e há desconto
//   escaneada      → é uma FOTO da página: não existe texto para extrair
//   datas-extenso  → "21 de novembro de 2026" e "R$ 1.850,00": precisa normalizar

type Item = { descricao: string; quantidade: number; valor_unitario: number };
type Invoice = {
  id: string;
  layout: "simples" | "colunas" | "total-no-topo" | "escaneada" | "datas-extenso";
  fornecedor: string;
  cnpj: string;
  numero: string;
  emissao: string; // ISO (gabarito)
  vencimento: string;
  emissaoTexto?: string; // como aparece no papel, se diferente de DD/MM/AAAA
  vencimentoTexto?: string;
  itens: Item[];
  desconto: number;
  total: number;
};

const INVOICES: Invoice[] = [
  {
    id: "NF-1", layout: "simples", fornecedor: "Papelaria Central Ltda", cnpj: "12.345.678/0001-95", numero: "000123",
    emissao: "2026-11-03", vencimento: "2026-12-03",
    itens: [
      { descricao: "Resma papel A4 500 folhas", quantidade: 10, valor_unitario: 32.9 },
      { descricao: "Caneta azul (caixa c/ 50)", quantidade: 4, valor_unitario: 18.5 },
    ],
    desconto: 0, total: 403,
  },
  {
    id: "NF-2", layout: "colunas", fornecedor: "TechParts Componentes S.A.", cnpj: "98.765.432/0001-10", numero: "4471",
    emissao: "2026-11-10", vencimento: "2026-11-25",
    itens: [
      { descricao: "Cabo HDMI 2m", quantidade: 15, valor_unitario: 24.9 },
      { descricao: "Mouse sem fio", quantidade: 8, valor_unitario: 59.9 },
      { descricao: "Teclado ABNT2", quantidade: 5, valor_unitario: 89 },
    ],
    desconto: 50, total: 1247.7,
  },
  {
    id: "NF-3", layout: "total-no-topo", fornecedor: "Café Serra Azul ME", cnpj: "45.678.901/0001-23", numero: "2026-0089",
    emissao: "2026-11-14", vencimento: "2026-12-14",
    itens: [
      { descricao: "Café em grãos 1kg", quantidade: 12, valor_unitario: 54 },
      { descricao: "Filtro de papel 103", quantidade: 30, valor_unitario: 4.5 },
    ],
    desconto: 39.15, total: 743.85,
  },
  {
    id: "NF-4", layout: "escaneada", fornecedor: "Gráfica Pixel Ltda", cnpj: "23.456.789/0001-01", numero: "7781",
    emissao: "2026-11-18", vencimento: "2026-12-18",
    itens: [
      { descricao: "Banner lona 2x1m", quantidade: 2, valor_unitario: 180 },
      { descricao: "Cartão de visita (milheiro)", quantidade: 3, valor_unitario: 95 },
    ],
    desconto: 0, total: 645,
  },
  {
    id: "NF-5", layout: "datas-extenso", fornecedor: "Limpeza Total Serviços Eireli", cnpj: "34.567.890/0001-12", numero: "556",
    emissao: "2026-11-21", vencimento: "2027-01-05",
    emissaoTexto: "21 de novembro de 2026", vencimentoTexto: "5 de janeiro de 2027",
    itens: [
      { descricao: "Limpeza mensal do escritório", quantidade: 1, valor_unitario: 1850 },
      { descricao: "Limpeza de vidros externos", quantidade: 1, valor_unitario: 420 },
    ],
    desconto: 0, total: 2270,
  },
];

// =============================================================================
// PARTE 2 — Desenhar as faturas (PDF com texto, PDF escaneado, imagem)
// =============================================================================
// Um layout só, em coordenadas de uma folha A4 (595 × 842 pontos, origem no canto
// de cima). O mesmo layout vira PDF (pdf-lib) ou imagem (SVG → PNG com sharp).

type El = { x: number; y: number; text: string; size?: number; bold?: boolean };
const W = 595;
const H = 842;
const brl = (n: number) => `R$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const br = (iso: string) => iso.split("-").reverse().join("/");

// Devolve os elementos NA ORDEM EM QUE SÃO DESENHADOS. É essa ordem que o
// extrator de texto devolve, não a ordem visual.
function layout(inv: Invoice): El[] {
  const subtotal = (i: Item) => i.quantidade * i.valor_unitario;
  const meta: [string, string][] = [
    ["CNPJ:", inv.cnpj],
    ["Fatura nº:", inv.numero],
    ["Emissão:", inv.emissaoTexto ?? br(inv.emissao)],
    ["Vencimento:", inv.vencimentoTexto ?? br(inv.vencimento)],
  ];
  const cols = [
    { x: 40, head: "Descrição", get: (i: Item) => i.descricao },
    { x: 330, head: "Qtd", get: (i: Item) => String(i.quantidade) },
    { x: 380, head: "Valor unit.", get: (i: Item) => brl(i.valor_unitario) },
    { x: 480, head: "Subtotal", get: (i: Item) => brl(subtotal(i)) },
  ];
  const rowY = (r: number) => 230 + r * 18;
  const endY = rowY(inv.itens.length) + 20;

  const els: El[] = [];
  if (inv.layout === "total-no-topo") els.push({ x: 380, y: 50, text: `TOTAL A PAGAR: ${brl(inv.total)}`, size: 12, bold: true });
  els.push({ x: 40, y: 60, text: inv.fornecedor, size: 16, bold: true });

  if (inv.layout === "colunas") {
    // Valores primeiro, rótulos depois; a tabela coluna por coluna. Visualmente igual, extração embaralhada.
    meta.forEach(([, v], i) => els.push({ x: 140, y: 90 + i * 16, text: v }));
    meta.forEach(([l], i) => els.push({ x: 40, y: 90 + i * 16, text: l }));
    for (const c of cols) {
      els.push({ x: c.x, y: 210, text: c.head, bold: true });
      inv.itens.forEach((it, r) => els.push({ x: c.x, y: rowY(r), text: c.get(it) }));
    }
  } else {
    meta.forEach(([l, v], i) => els.push({ x: 40, y: 90 + i * 16, text: `${l} ${v}` }));
    for (const c of cols) els.push({ x: c.x, y: 210, text: c.head, bold: true });
    inv.itens.forEach((it, r) => cols.forEach((c) => els.push({ x: c.x, y: rowY(r), text: c.get(it) })));
  }
  if (inv.desconto) els.push({ x: 380, y: endY, text: `Desconto: -${brl(inv.desconto)}` });
  if (inv.layout !== "total-no-topo") els.push({ x: 380, y: endY + 20, text: `TOTAL: ${brl(inv.total)}`, size: 12, bold: true });
  els.push({ x: 40, y: 800, text: "Pagamento por boleto ou Pix. Multa de 2% após o vencimento.", size: 8 });
  return els;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function toSvg(els: El[]): string {
  const texts = els
    .map((e) => `<text x="${e.x}" y="${e.y}" font-size="${e.size ?? 10}" font-weight="${e.bold ? "bold" : "normal"}">${esc(e.text)}</text>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="white"/><g font-family="Helvetica, Arial, sans-serif" fill="#222">${texts}</g></svg>`;
}

// Imagem da fatura com `width` pixels de largura.
async function toPng(inv: Invoice, width: number, scanned = false): Promise<Buffer> {
  let img = sharp(Buffer.from(toSvg(layout(inv))), { density: (72 * width) / W }).flatten({ background: "#fff" });
  // "Escaneado": levemente torto, acinzentado e com ruído de compressão.
  if (scanned) img = sharp(await img.rotate(1.2, { background: "#f4f4f0" }).modulate({ brightness: 0.96 }).jpeg({ quality: 55 }).toBuffer());
  return img.png().toBuffer();
}

async function toPdf(inv: Invoice): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Fatura ${inv.numero} - ${inv.fornecedor}`);
  const page = pdf.addPage([W, H]);
  if (inv.layout === "escaneada") {
    // Só uma imagem na página: é assim que chega um documento escaneado.
    const png = await pdf.embedPng(await toPng(inv, 1240, true));
    page.drawImage(png, { x: 0, y: 0, width: W, height: H });
  } else {
    const regular = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    for (const e of layout(inv))
      page.drawText(e.text, { x: e.x, y: H - e.y, size: e.size ?? 10, font: e.bold ? bold : regular, color: rgb(0.13, 0.13, 0.13) });
  }
  return pdf.save();
}

async function generate() {
  mkdirSync(DIR, { recursive: true });
  for (const inv of INVOICES) {
    writeFileSync(`${DIR}/${inv.id}.pdf`, await toPdf(inv));
    console.log(`${DIR}/${inv.id}.pdf  (${inv.layout})`);
  }
  writeFileSync(`${DIR}/gabarito.json`, JSON.stringify(INVOICES, null, 2));
  console.log(`${DIR}/gabarito.json`);
}

async function ensureGenerated() {
  if (!INVOICES.every((i) => existsSync(`${DIR}/${i.id}.pdf`))) await generate();
}

// =============================================================================
// PARTE 3 — Extração estruturada e correção por campo
// =============================================================================

const Fatura = z.object({
  fornecedor: z.string(),
  cnpj: z.string().describe("só os 14 dígitos"),
  numero: z.string(),
  emissao: z.string().describe("AAAA-MM-DD"),
  vencimento: z.string().describe("AAAA-MM-DD"),
  itens: z.array(z.object({ descricao: z.string(), quantidade: z.number(), valor_unitario: z.number() })),
  desconto: z.number(),
  total: z.number(),
});
type Fatura = z.infer<typeof Fatura>;

const SYSTEM =
  "Você extrai dados de faturas de fornecedores. Datas no formato AAAA-MM-DD. Valores como número (1234.56), " +
  "CNPJ só com dígitos. Se um campo não aparecer no documento, use \"\" ou 0. Nunca invente um valor.";

const FIELDS = ["fornecedor", "cnpj", "numero", "emissao", "vencimento", "itens", "total"] as const;
type Field = (typeof FIELDS)[number];

// Correção campo a campo, com normalização: "12.345.678/0001-95" e "12345678000195" são o mesmo CNPJ.
function score(inv: Invoice, got: Fatura | null): Record<Field, boolean> {
  const digits = (s: string) => s.replace(/\D/g, "");
  const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
  const g = got;
  return {
    fornecedor: !!g && g.fornecedor.toLowerCase().includes(inv.fornecedor.toLowerCase().split(" ")[0]),
    cnpj: !!g && digits(g.cnpj) === digits(inv.cnpj),
    numero: !!g && g.numero.trim() === inv.numero,
    emissao: !!g && g.emissao === inv.emissao,
    vencimento: !!g && g.vencimento === inv.vencimento,
    itens:
      !!g &&
      g.itens.length === inv.itens.length &&
      inv.itens.every((it, i) => g.itens[i].quantidade === it.quantidade && near(g.itens[i].valor_unitario, it.valor_unitario)),
    total: !!g && near(g.total, inv.total),
  };
}

const pdfBlock = (id: string): Anthropic.DocumentBlockParam => ({
  type: "document",
  source: { type: "base64", media_type: "application/pdf", data: readFileSync(`${DIR}/${id}.pdf`).toString("base64") },
});

async function extract(client: Anthropic, content: Anthropic.ContentBlockParam[]) {
  const t0 = performance.now();
  const res = await client.messages.parse({
    model: MODEL,
    max_tokens: 8000,
    output_config: { effort: "low", format: zodOutputFormat(Fatura) },
    system: SYSTEM,
    messages: [{ role: "user", content: [...content, { type: "text", text: "Extraia os dados desta fatura." }] }],
  });
  return { data: res.parsed_output ?? null, usage: res.usage, ms: Math.round(performance.now() - t0) };
}

// =============================================================================
// DEMO 1 — PDF direto vs texto extraído
// =============================================================================
// PDF direto: o modelo recebe o texto da página E uma imagem dela. Vê o layout,
//   tabelas e o que está escaneado. Custa mais tokens de entrada.
// Texto extraído: você tira o texto (unpdf) e manda só ele. Barato, mas perde o
//   layout, sai na ordem em que foi desenhado e não existe em PDF escaneado.

async function extractDemo() {
  await ensureGenerated();
  const client = new Anthropic();
  const rows = await Promise.all(
    INVOICES.map(async (inv) => {
      const { text } = await extractText(new Uint8Array(readFileSync(`${DIR}/${inv.id}.pdf`)), { mergePages: true });
      const [viaPdf, viaText] = await Promise.all([
        extract(client, [pdfBlock(inv.id)]),
        extract(client, [{ type: "text", text: `<documento>\n${text}\n</documento>` }]),
      ]);
      return { inv, text, viaPdf, viaText };
    }),
  );

  const mark = (ok: boolean) => (ok ? "✓" : "✗");
  const totals = { pdf: { ok: 0, tok: 0, usd: 0 }, text: { ok: 0, tok: 0, usd: 0 }, hybrid: { ok: 0, usd: 0 } };
  for (const { inv, text, viaPdf, viaText } of rows) {
    const sp = score(inv, viaPdf.data);
    const st = score(inv, viaText.data);
    const okP = FIELDS.filter((f) => sp[f]).length;
    const okT = FIELDS.filter((f) => st[f]).length;
    console.log(`\n── ${inv.id} (${inv.layout}) ── texto extraído: ${text.trim().length} caracteres`);
    console.log(`  ${"".padEnd(12)} ${FIELDS.map((f) => f.slice(0, 6).padEnd(7)).join("")}`);
    console.log(`  ${"PDF direto".padEnd(12)} ${FIELDS.map((f) => mark(sp[f]).padEnd(7)).join("")} ${okP}/${FIELDS.length} | entrada ${String(viaPdf.usage.input_tokens).padStart(5)} tokens | ${usd(cost(viaPdf.usage))}`);
    console.log(`  ${"só texto".padEnd(12)} ${FIELDS.map((f) => mark(st[f]).padEnd(7)).join("")} ${okT}/${FIELDS.length} | entrada ${String(viaText.usage.input_tokens).padStart(5)} tokens | ${usd(cost(viaText.usage))}`);
    if (inv.layout === "colunas") console.log(`  texto extraído (início): ${text.replace(/\s+/g, " ").slice(0, 110)}…`);

    totals.pdf.ok += okP; totals.pdf.tok += viaPdf.usage.input_tokens; totals.pdf.usd += cost(viaPdf.usage);
    totals.text.ok += okT; totals.text.tok += viaText.usage.input_tokens; totals.text.usd += cost(viaText.usage);
    // Híbrido: usa o texto quando ele existe; PDF quando não há camada de texto (escaneado).
    // Aqui calculado a partir das duas rodadas, sem chamada extra. Na vida real você faria só uma delas.
    const useText = text.trim().length >= 50;
    totals.hybrid.ok += useText ? okT : okP;
    totals.hybrid.usd += useText ? cost(viaText.usage) : cost(viaPdf.usage);
  }
  const n = INVOICES.length * FIELDS.length;
  console.log(`\n── resumo (${MODEL}) ──`);
  console.log(`  PDF direto  ${totals.pdf.ok}/${n} campos | ${totals.pdf.tok} tokens de entrada | ${usd(totals.pdf.usd)}`);
  console.log(`  só texto    ${totals.text.ok}/${n} campos | ${totals.text.tok} tokens de entrada | ${usd(totals.text.usd)}`);
  console.log(`  híbrido     ${totals.hybrid.ok}/${n} campos | ${usd(totals.hybrid.usd)}  (texto se houver camada de texto, senão PDF)`);
}

// =============================================================================
// DEMO 2 — Imagem: resolução × tokens × acerto
// =============================================================================
// Uma imagem custa tokens pelo TAMANHO em pixels, não pelo conteúdo. Pequena
// demais, o modelo não lê os números. Grande demais, você paga por pixels que
// não ajudam (e acima de um limite a API reduz a imagem de qualquer jeito).

async function imageDemo() {
  const client = new Anthropic();
  const inv = INVOICES[1];
  console.log(`${inv.id}: a mesma fatura, só a resolução muda\n`);
  for (const width of [300, 600, 1200, 2400]) {
    const png = await toPng(inv, width);
    const { height = 0 } = await sharp(png).metadata();
    const image: Anthropic.ImageBlockParam = { type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") } };
    // count_tokens: quanto a imagem custa ANTES de mandar (é grátis).
    const { input_tokens } = await client.messages.countTokens({ model: MODEL, messages: [{ role: "user", content: [image] }] });
    const r = await extract(client, [image]);
    const s = score(inv, r.data);
    const ok = FIELDS.filter((f) => s[f]).length;
    const wrong = FIELDS.filter((f) => !s[f]);
    console.log(
      `  ${String(width).padStart(4)} × ${String(height).padEnd(4)} px | ${String(input_tokens).padStart(5)} tokens só da imagem | ` +
        `${ok}/${FIELDS.length} campos${wrong.length ? ` (errou: ${wrong.join(", ")})` : ""} | ${usd(cost(r.usage))}`,
    );
  }
  console.log("\nEscolha a menor resolução que ainda acerta tudo no SEU eval. Para fotos de celular, reduza antes de enviar.");
}

// =============================================================================
// DEMO 3 — Citações: de onde veio a resposta
// =============================================================================
// Com citations ligado no bloco do documento, a resposta vem em pedaços, e cada
// pedaço afirmativo aponta o trecho e a PÁGINA do PDF que o sustenta. É o "RAG
// com prova" do tópico 4, para documentos.

async function citeDemo(question: string) {
  await ensureGenerated();
  const client = new Anthropic();
  const docs: Anthropic.DocumentBlockParam[] = ["NF-2", "NF-3"].map((id) => ({ ...pdfBlock(id), title: `Fatura ${id}`, citations: { enabled: true } }));
  const msg = await client.messages.create({
    model: MODEL,
    max_tokens: 8000,
    output_config: { effort: "low" },
    messages: [{ role: "user", content: [...docs, { type: "text", text: question }] }],
  });
  console.log(`pergunta: ${question}\n`);
  for (const b of msg.content) {
    if (b.type !== "text") continue;
    process.stdout.write(b.text);
    for (const c of b.citations ?? [])
      if (c.type === "page_location")
        process.stdout.write(`\x1b[2m [${c.document_title}, p. ${c.start_page_number}: "${c.cited_text.replace(/\s+/g, " ").trim().slice(0, 60)}"]\x1b[0m`);
  }
  console.log(`\n\ncusto: ${usd(cost(msg.usage))}`);
}

// =============================================================================
// DEMO 4 — Extração em lote
// =============================================================================
// Ninguém está esperando a extração de 5.000 faturas do mês: Batch API, metade do
// preço (tópico 9.6). O schema vai em output_config.format, como no create().

async function batchDemo(existingId?: string) {
  await ensureGenerated();
  const client = new Anthropic();
  const { type, schema } = zodOutputFormat(Fatura); // no batch não há parse automático: só o schema
  let id = existingId;
  if (!id) {
    const batch = await client.messages.batches.create({
      requests: INVOICES.map((inv) => ({
        custom_id: inv.id,
        params: {
          model: MODEL,
          max_tokens: 8000,
          output_config: { effort: "low", format: { type, schema } },
          system: SYSTEM,
          messages: [{ role: "user", content: [pdfBlock(inv.id), { type: "text", text: "Extraia os dados desta fatura." }] }],
        },
      })),
    });
    id = batch.id;
    console.log(`lote enviado: ${id}\n(se cansar de esperar: Ctrl+C e depois "npm run lote -- ${id}")\n`);
  }

  for (;;) {
    const b = await client.messages.batches.retrieve(id);
    if (b.processing_status === "ended") break;
    console.log(`${new Date().toLocaleTimeString()} ${b.processing_status}: ${b.request_counts.processing} processando`);
    await new Promise((r) => setTimeout(r, 20_000));
  }

  // Resultados chegam em qualquer ordem: use o custom_id.
  let ok = 0;
  let spent = 0;
  for await (const r of await client.messages.batches.results(id)) {
    const inv = INVOICES.find((i) => i.id === r.custom_id)!;
    if (r.result.type !== "succeeded") {
      console.log(`✗ ${r.custom_id}: ${r.result.type}`);
      continue;
    }
    const m = r.result.message;
    spent += cost(m.usage, true);
    const raw = m.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    // Valide de novo do seu lado: o schema garante o formato, não que os valores façam sentido.
    const parsed = Fatura.safeParse(JSON.parse(raw));
    const s = score(inv, parsed.success ? parsed.data : null);
    const n = FIELDS.filter((f) => s[f]).length;
    ok += n;
    const sum = parsed.success ? parsed.data.itens.reduce((a, i) => a + i.quantidade * i.valor_unitario, 0) - parsed.data.desconto : NaN;
    const coherent = parsed.success && Math.abs(sum - parsed.data.total) < 0.01;
    console.log(`${n === FIELDS.length ? "✓" : "✗"} ${inv.id} ${n}/${FIELDS.length} campos | itens − desconto = total? ${coherent ? "sim" : "NÃO → revisão humana"}`);
  }
  console.log(`\n${ok}/${INVOICES.length * FIELDS.length} campos | custo com 50% de desconto: ${usd(spent)}`);
}

// =============================================================================
// Linha de comando
// =============================================================================

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "gerar") await generate();
else if (cmd === "extrair") await extractDemo();
else if (cmd === "imagem") await imageDemo();
else if (cmd === "citar") await citeDemo(rest.join(" ") || "Qual das duas faturas tem desconto maior, e de quanto é cada desconto?");
else if (cmd === "lote") await batchDemo(rest[0]);
else console.log('uso: npm run gerar | npm run extrair | npm run imagem | npm run citar -- "pergunta" | npm run lote [-- <id>]');
