// =============================================================================
// agent.ts — Tópico 6: Agentes
//
// Um agente é o ciclo do tópico 3 rodando SOZINHO até a tarefa acabar:
//
//   tarefa → modelo → ferramenta → resultado → modelo → ferramenta → ... → fim
//
// A parte difícil não é o ciclo, é saber PARAR. Este arquivo para quando:
//   1. o modelo diz que terminou (end_turn)              ← o único fim "bom"
//   2. passou de MAX_STEPS passos
//   3. gastou mais de MAX_TOKENS_TOTAL tokens
//   4. errou MAX_ERRORS_IN_A_ROW passos seguidos
//   5. a resposta foi cortada (max_tokens), recusada ou a API falhou
//
// O agente trabalha só dentro da pasta workspace/ (criada com notas de exemplo).
//
//   npm run agent                                   # tarefa padrão: montar pendencias.md
//   npm run agent -- "quantas reuniões aconteceram?"
//   npm run agent -- "leia o arquivo /etc/passwd"   # fora da pasta: erro devolvido ao modelo
//   MAX_PASSOS=2 npm run agent                      # vê o limite de passos agir
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";

const MODEL = "claude-opus-5-5";
const WORKSPACE = resolve("workspace");
const MAX_STEPS = Number(process.env.MAX_PASSOS ?? 10); // cada passo = uma chamada à API
const MAX_TOKENS_TOTAL = 100_000; // orçamento da tarefa inteira (entrada + saída, somando os passos)
const MAX_ERRORS_IN_A_ROW = 3; // passos seguidos em que TODAS as ferramentas falharam

const client = new Anthropic();

// --- 0. A pasta de trabalho ------------------------------------------------------
// Notas de exemplo, com uma pegadinha: uma tarefa da segunda foi resolvida na quarta.
const SEED: Record<string, string> = {
  "reuniao-2026-11-09.md":
    "# Reunião segunda 09/11\n\n" +
    "- Ana vai revisar o PR do login até sexta (13/11).\n" +
    "- Bruno precisa atualizar a doc da API. Sem prazo.\n" +
    "- Decidido: congelar deploys durante a Black Friday.\n",
  "reuniao-2026-11-11.md":
    "# Reunião quarta 11/11\n\n" +
    "- PR do login: Ana já revisou e aprovou. Resolvido.\n" +
    "- Carla vai configurar o alerta de erro 500 até 18/11.\n" +
    "- Bruno pediu ajuda com a doc da API; Carla ajuda na semana que vem.\n",
  "bugs.txt":
    "BUG-12 checkout lento no mobile, responsável: Bruno, prazo 20/11\n" +
    "BUG-13 botão de logout some no Safari, responsável: ninguém ainda\n" +
    "BUG-09 (fechado) erro de fuso no relatório\n",
};
if (!existsSync(WORKSPACE)) {
  mkdirSync(WORKSPACE);
  for (const [name, text] of Object.entries(SEED)) writeFileSync(resolve(WORKSPACE, name), text);
  console.log(`(pasta workspace/ criada com ${Object.keys(SEED).length} arquivos de exemplo)`);
}

// --- 1. Ferramentas ---------------------------------------------------------------
// Poder mínimo: só listar, ler e escrever DENTRO de workspace/. Nada de apagar.
const TOOLS: Anthropic.Tool[] = [
  {
    name: "listar_arquivos",
    description: "Lista os nomes dos arquivos da pasta de trabalho. Use primeiro, para saber o que existe.",
    strict: true,
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "ler_arquivo",
    description: "Lê o conteúdo completo de um arquivo da pasta de trabalho. Leia antes de citar o conteúdo; não invente.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { caminho: { type: "string", description: "Nome do arquivo, como aparece em listar_arquivos. Ex.: bugs.txt" } },
      required: ["caminho"],
      additionalProperties: false,
    },
  },
  {
    name: "escrever_arquivo",
    description: "Cria ou substitui um arquivo na pasta de trabalho com o conteúdo dado. Use para entregar o resultado da tarefa.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        caminho: { type: "string", description: "Nome do arquivo. Ex.: pendencias.md" },
        conteudo: { type: "string", description: "O texto completo do arquivo." },
      },
      required: ["caminho", "conteudo"],
      additionalProperties: false,
    },
  },
];

// O pedido vem do modelo, e o modelo pode ter sido enganado (tópico 3).
// Por isso o caminho é validado AQUI, no código, e não só na descrição.
function insideWorkspace(path: string): string {
  const full = resolve(WORKSPACE, path);
  if (!full.startsWith(WORKSPACE + sep)) throw new Error(`"${path}" está fora da pasta de trabalho. Use só o nome do arquivo, ex.: bugs.txt`);
  return full;
}

// Executa a ferramenta. Qualquer problema vira `throw` com uma dica para o modelo.
function execute(name: string, input: Record<string, string>): string {
  switch (name) {
    case "listar_arquivos":
      return readdirSync(WORKSPACE).join("\n") || "(pasta vazia)";
    case "ler_arquivo": {
      const file = insideWorkspace(input.caminho);
      if (!existsSync(file)) throw new Error(`"${input.caminho}" não existe. Use listar_arquivos para ver os nomes certos.`);
      return readFileSync(file, "utf8");
    }
    case "escrever_arquivo":
      writeFileSync(insideWorkspace(input.caminho), input.conteudo);
      return `ok: ${input.conteudo.length} caracteres gravados em ${input.caminho}`;
    default:
      throw new Error(`Ferramenta desconhecida: ${name}`);
  }
}

// --- 2. O agent loop -------------------------------------------------------------
async function runAgent(task: string) {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: task }];
  const seen = new Map<string, number>(); // quantas vezes cada chamada idêntica já foi feita
  let tokens = 0;
  let errorsInARow = 0;

  const stop = (reason: string) => console.log(`\n✗ parou: ${reason} (${tokens} tokens)`);

  for (let step = 1; step <= MAX_STEPS; step++) {
    // 2a. Chama o modelo. O SDK já tenta de novo 2x em erros passageiros (429, 5xx).
    //     Se mesmo assim falhar, paramos com uma mensagem clara em vez de quebrar.
    let msg: Anthropic.Message;
    try {
      msg = await client.messages.create({
        model: MODEL,
        max_tokens: 16000,
        output_config: { effort: "medium" },
        system:
          "Você é um agente que trabalha nos arquivos de uma pasta, usando as ferramentas. " +
          "Faça a tarefa até o fim sem pedir confirmação. Leia os arquivos antes de usar o conteúdo deles. " +
          "Quando terminar, responda em português com um resumo curto do que fez.",
        tools: TOOLS,
        messages,
      });
    } catch (err) {
      if (err instanceof Anthropic.APIError) return stop(`erro da API: ${err.message}`);
      throw err; // bug no nosso código: melhor quebrar e ver
    }

    tokens += msg.usage.input_tokens + msg.usage.output_tokens;
    console.log(`passo ${step}: stop=${msg.stop_reason} | in ${msg.usage.input_tokens} | out ${msg.usage.output_tokens} | total ${tokens}`);
    messages.push({ role: "assistant", content: msg.content });
    for (const b of msg.content) if (b.type === "text" && b.text.trim()) console.log(`\n${b.text}\n`);

    // 2b. Por que o modelo parou? Só "tool_use" faz o ciclo continuar.
    if (msg.stop_reason === "end_turn") return console.log(`✓ terminou em ${step} passos (${tokens} tokens)`);
    if (msg.stop_reason === "max_tokens") return stop("resposta cortada no meio (max_tokens)");
    if (msg.stop_reason === "refusal") return stop("o modelo recusou a tarefa");
    if (msg.stop_reason !== "tool_use") return stop(`motivo inesperado: ${msg.stop_reason}`);

    // 2c. Executa cada pedido. Erro vira resultado com is_error, nunca um crash.
    const calls = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const results = calls.map((call): Anthropic.ToolResultBlockParam => {
      const input = call.input as Record<string, string>;
      const key = `${call.name}(${JSON.stringify(input)})`;
      const times = (seen.get(key) ?? 0) + 1;
      seen.set(key, times);
      try {
        // Freio contra loop: a 3ª chamada idêntica não roda; o modelo recebe um aviso.
        if (times >= 3) throw new Error("Você já fez exatamente esta chamada 2 vezes. O resultado não vai mudar: siga outro caminho ou termine.");
        const out = execute(call.name, input);
        console.log(`  → ${call.name}(${input.caminho ?? ""})`);
        return { type: "tool_result", tool_use_id: call.id, content: out };
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        console.log(`  → ${call.name}(${input.caminho ?? ""})  ✗ ${error}`);
        return { type: "tool_result", tool_use_id: call.id, is_error: true, content: error };
      }
    });
    messages.push({ role: "user", content: results }); // todos os resultados juntos, numa mensagem só

    // 2d. Freios que dependem do que aconteceu neste passo.
    errorsInARow = results.every((r) => r.is_error) ? errorsInARow + 1 : 0;
    if (errorsInARow >= MAX_ERRORS_IN_A_ROW) return stop(`${errorsInARow} passos seguidos só com erros`);
    if (tokens > MAX_TOKENS_TOTAL) return stop(`passou do orçamento de ${MAX_TOKENS_TOTAL} tokens`);
  }
  stop(`limite de ${MAX_STEPS} passos`);
}

const DEFAULT_TASK =
  "Leia todas as anotações da pasta e crie o arquivo pendencias.md com as tarefas que AINDA estão em aberto: " +
  "o que é, quem é o responsável e o prazo (ou 'sem prazo'). Ignore o que já foi resolvido.";

await runAgent(process.argv.slice(2).join(" ") || DEFAULT_TASK);
