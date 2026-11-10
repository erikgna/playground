// =============================================================================
// context.ts — Tópico 5: Context Engineering
//
// O modelo não lembra de nada. Tudo que ele "sabe" sobre você vem do que
// ESTE arquivo monta e envia a cada chamada:
//
//   system   = regras + memória de longo prazo (memory.json) + resumo do passado
//   messages = a conversa atual (memória de curto prazo)
//
// Quando a conversa fica grande (COMPACT_AT tokens), ela vira um resumo.
//
//   npm start
//   > meu nome é Ana, moro em Curitiba e programo em Go   (o modelo salva com `lembrar`)
//   > /contexto        mostra o que o modelo vai ler, e quantos tokens custa
//   > /compactar       resume a conversa agora
//   > /sair            e depois `npm start` de novo: ele ainda lembra de você
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as readline from "node:readline";

const MODEL = "claude-opus-5-5";
const MEMORY_FILE = "memory.json";
const COMPACT_AT = 3_000; // tamanho para resumir. Baixo de propósito, para ver acontecer logo.

const client = new Anthropic();

// --- 1. Memória de longo prazo ------------------------------------------------
// Fica num arquivo, fora do modelo. Continua existindo depois que o chat fecha.
// Cada fato tem uma chave: salvar "cidade" de novo SUBSTITUI o valor antigo.
// Assim não ficam dois fatos brigando ("mora em SP" e "mora no RJ").
type Memory = Record<string, { valor: string; em: string }>;

const loadMemory = (): Memory => (existsSync(MEMORY_FILE) ? JSON.parse(readFileSync(MEMORY_FILE, "utf8")) : {});

function saveFact(chave: string, valor: string) {
  const mem = loadMemory();
  mem[chave] = { valor, em: new Date().toISOString().slice(0, 10) }; // a data ajuda a saber se o fato ficou velho
  writeFileSync(MEMORY_FILE, JSON.stringify(mem, null, 2));
}

// O próprio modelo decide o que vale guardar, chamando esta ferramenta (tópico 3).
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

// --- 2. Montando o que o modelo lê ------------------------------------------------
// A memória entra nas regras (system) só no início e depois de cada resumo.
// Fatos salvos no meio da conversa já estão no histórico.
// Mudar o system a cada mensagem deixaria tudo mais caro (perde o cache).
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

// --- 3. Uma mensagem do usuário (com o ciclo de ferramentas do tópico 3) ---------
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
      messages.splice(start); // desfaz essa mensagem inteira
      return console.log("(recusado)");
    }
    messages.push({ role: "assistant", content: msg.content });
    for (const b of msg.content) if (b.type === "text") console.log(b.text);

    if (msg.stop_reason !== "tool_use") {
      // input_tokens = tamanho de tudo que acabou de ser enviado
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

// --- 4. Resumir a conversa (compactação) -------------------------------------------
// Troca a conversa inteira por um resumo. Perde detalhes, ganha espaço.
// O resumo anterior entra junto, então nada importante se perde entre resumos.
async function compact() {
  if (!messages.length) return console.log("(nada para compactar)");

  // Pega só o texto da conversa: pensamentos e chamadas de ferramenta não ajudam o resumo.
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
  messages.length = 0; // apaga a conversa
  system = buildSystem(); // recomeça com: memória (lida do arquivo) + resumo
  console.log(`\n[compactado: ${before} mensagens → resumo]\n${summary}`);
}

// --- 5. Ver o que o modelo vai ler ---------------------------------------------------
// Contar tokens é grátis. O "(próxima pergunta)" simula a próxima mensagem.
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

// --- Linha de comando ---------------------------------------------------------------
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
