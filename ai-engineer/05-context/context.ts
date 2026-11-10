// =============================================================================
// context.ts — Tópico 5: Context Engineering
//
// O modelo não lembra de nada entre chamadas. Tudo que ele "sabe" sobre você
// está no contexto que ESTE arquivo monta:
//
//   system   = instruções + memória de longo prazo (memory.json) + resumo do passado
//   messages = histórico recente (memória de curto prazo)
//
// Quando o histórico passa de COMPACT_AT tokens, ele vira um resumo (compactação).
//
//   npm start
//   > meu nome é Ana, moro em Curitiba e programo em Go   (o modelo chama `lembrar`)
//   > /contexto        mostra o que vai na próxima chamada, e quantos tokens custa
//   > /compactar       força a compactação agora
//   > /sair            e depois `npm start` de novo: a memória de longo prazo continua
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as readline from "node:readline";

const MODEL = "claude-opus-5-5";
const MEMORY_FILE = "memory.json";
const COMPACT_AT = 3_000; // tokens de entrada. Baixo de propósito, para ver acontecer. Na vida real: bem mais.

const client = new Anthropic();

// --- 1. Memória de longo prazo ------------------------------------------------
// Fica fora do modelo, num arquivo. Sobrevive ao fim da conversa.
// Chave → valor: salvar "cidade" de novo SUBSTITUI o valor antigo. É assim que
// este exemplo evita memória conflitante ("moro em SP" e depois "moro no RJ").
type Memory = Record<string, { valor: string; em: string }>;

const loadMemory = (): Memory => (existsSync(MEMORY_FILE) ? JSON.parse(readFileSync(MEMORY_FILE, "utf8")) : {});

function saveFact(chave: string, valor: string) {
  const mem = loadMemory();
  mem[chave] = { valor, em: new Date().toISOString().slice(0, 10) }; // a data ajuda a julgar se o fato envelheceu
  writeFileSync(MEMORY_FILE, JSON.stringify(mem, null, 2));
}

// O modelo decide o que vale guardar, chamando esta ferramenta (tópico 3).
const TOOLS: Anthropic.Tool[] = [
  {
    name: "lembrar",
    description:
      "Salva um fato duradouro sobre o usuário (nome, cidade, preferências, projetos) na memória de longo prazo. " +
      "Use quando o usuário contar algo que vale lembrar em conversas futuras. Não use para detalhes passageiros da conversa. " +
      "Se a chave já existir, o valor é substituído: use a mesma chave para atualizar um fato que mudou.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        chave: { type: "string", description: "Nome curto e estável do fato, em minúsculas. Ex.: nome, cidade, linguagem_favorita" },
        valor: { type: "string", description: "O fato, numa frase curta." },
      },
      required: ["chave", "valor"],
      additionalProperties: false,
    },
  },
];

// --- 2. Montagem do contexto ---------------------------------------------------
// A memória de longo prazo entra no system UMA vez: no início da sessão e depois
// de cada compactação. Fatos salvos no meio da sessão já estão no histórico.
// Mexer no system a cada turno invalidaria o cache e os blocos de thinking.
let summary = ""; // resumo do que já foi compactado
const messages: Anthropic.MessageParam[] = []; // memória de curto prazo
let system = buildSystem();

function buildSystem(): string {
  const facts = Object.entries(loadMemory()).map(([k, f]) => `- ${k}: ${f.valor} (salvo em ${f.em})`);
  return [
    "Você é um assistente pessoal. Responda em português, de forma curta.",
    "Use a memória abaixo para personalizar as respostas, sem repeti-la sem motivo.",
    "Se a conversa atual contradizer a memória, vale a conversa: atualize o fato com `lembrar`.",
    `<memoria_longo_prazo>\n${facts.join("\n") || "(vazia)"}\n</memoria_longo_prazo>`,
    summary && `<resumo_da_conversa_ate_aqui>\n${summary}\n</resumo_da_conversa_ate_aqui>`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

// --- 3. Um turno de conversa (com o ciclo de ferramentas do tópico 3) -----------
async function turn(text: string) {
  const start = messages.length;
  messages.push({ role: "user", content: text });

  for (let round = 1; round <= 5; round++) {
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: "low" },
      system,
      tools: TOOLS,
      messages,
    });
    if (msg.stop_reason === "refusal") {
      messages.splice(start); // desfaz o turno inteiro
      return console.log("(recusado)");
    }
    messages.push({ role: "assistant", content: msg.content });
    for (const b of msg.content) if (b.type === "text") console.log(b.text);

    if (msg.stop_reason !== "tool_use") {
      // input_tokens = tamanho do contexto que acabou de ser enviado
      console.log(`[contexto: ${msg.usage.input_tokens} tokens | ${messages.length} mensagens | compacta acima de ${COMPACT_AT}]`);
      if (msg.usage.input_tokens > COMPACT_AT) await compact();
      return;
    }

    const calls = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const results = calls.map((call): Anthropic.ToolResultBlockParam => {
      const { chave, valor } = call.input as { chave: string; valor: string };
      saveFact(chave, valor);
      console.log(`  → lembrar(${chave} = "${valor}")`);
      return { type: "tool_result", tool_use_id: call.id, content: "salvo" };
    });
    messages.push({ role: "user", content: results });
  }
}

// --- 4. Compactação --------------------------------------------------------------
// Troca o histórico inteiro por um resumo. Perde detalhe, ganha espaço.
// O resumo anterior entra junto, então o resumo vai "rolando" pela conversa.
async function compact() {
  if (!messages.length) return console.log("(nada para compactar)");

  // Só o texto: thinking, tool_use e tool_result não interessam ao resumo.
  const transcript = messages
    .map((m) => {
      const text =
        typeof m.content === "string"
          ? m.content
          : m.content.map((b) => (b.type === "text" ? b.text : "")).filter(Boolean).join("\n");
      return text && `${m.role === "user" ? "Usuário" : "Assistente"}: ${text}`;
    })
    .filter(Boolean)
    .join("\n\n");

  const msg = await client.messages.create({
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: "low" },
    system: "Você resume conversas para que elas possam continuar depois sem o histórico completo.",
    messages: [
      {
        role: "user",
        content:
          (summary ? `<resumo_anterior>\n${summary}\n</resumo_anterior>\n\n` : "") +
          `<conversa>\n${transcript}\n</conversa>\n\n` +
          "Resuma em no máximo 8 tópicos curtos: assuntos tratados, decisões e conclusões, " +
          "perguntas em aberto e o que o usuário estava fazendo por último. Descarte o que não será mais útil.",
      },
    ],
  });
  const text = msg.content.find((b) => b.type === "text")?.text;
  if (msg.stop_reason !== "end_turn" || !text) return console.log(`(compactação falhou: ${msg.stop_reason}; histórico mantido)`);

  const before = messages.length;
  summary = text;
  messages.length = 0; // esvazia o histórico
  system = buildSystem(); // novo começo: memória (recarregada do disco) + resumo
  console.log(`\n[compactado: ${before} mensagens → resumo]\n${summary}`);
}

// --- 5. Ver o contexto -------------------------------------------------------------
// countTokens é grátis. O "(próxima pergunta)" no fim simula a próxima chamada.
async function showContext() {
  const { input_tokens } = await client.messages.countTokens({
    model: MODEL,
    system,
    tools: TOOLS,
    messages: [...messages, { role: "user", content: "(próxima pergunta)" }],
  });
  console.log(`----- system -----\n${system}\n------------------`);
  console.log(`histórico: ${messages.length} mensagens | próxima chamada: ~${input_tokens} tokens`);
}

// --- CLI ---------------------------------------------------------------------------
console.log(`memória de longo prazo: ${Object.keys(loadMemory()).length} fatos em ${MEMORY_FILE}`);
console.log("comandos: /contexto  /compactar  /sair");

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "\n> " });
rl.prompt();
for await (const raw of rl) {
  const line = raw.trim();
  if (line === "/sair") break;
  if (line === "/contexto") await showContext();
  else if (line === "/compactar") await compact();
  else if (line) await turn(line);
  rl.prompt();
}
rl.close();
