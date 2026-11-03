// =============================================================================
// chat.ts — Tópico 1.4: CLI de chat com streaming
//
// Um chat no terminal, sem framework, que mostra a cada turno os conceitos do
// tópico 1: tokens enviados, % da janela de contexto usada, tokens de saída,
// latência até o primeiro token e custo.
//
// Tópico 3: o chat tem ferramentas (ler arquivos do projeto, buscar na web).
// Ver tools.ts.
//
// Comandos:
//   /extrair <texto>  extrai um ticket estruturado (tópico 2, ver extract.ts)
//   /limpar           apaga o histórico (útil para comparar respostas)
//   /sair             encerra
//
// Rodar:  npm run chat      (precisa de ANTHROPIC_API_KEY no ambiente)
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";
import * as readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { extract } from "./extract.js"; // .js mesmo: é como o Node resolve módulos ESM
import { askWithTools, MODEL, preview, TOOLS, TOOLS_SYSTEM } from "./tools.js";

// Preço do Claude Opus 5.5 em US$ por 1 milhão de tokens (e por busca web). Saída custa 5x mais
// que entrada, então "responda em uma frase" economiza de verdade.
const PRICE = { input: 4, output: 20, webSearch: 10 / 1000 }; // busca web: US$ 10 por mil

const SYSTEM = `Você é um assistente conciso. Responda em português.\n\n${TOOLS_SYSTEM}`;

const client = new Anthropic();

// A "memória" do chat. A API é STATELESS: não lembra de nada entre chamadas.
// A cada turno mandamos o histórico INTEIRO de novo — por isso o custo de
// entrada cresce a cada pergunta, mesmo que suas perguntas sejam curtas.
const history: Anthropic.Beta.Messages.BetaMessageParam[] = [];

function cost(inputTokens: number, outputTokens: number): number {
  return (inputTokens * PRICE.input + outputTokens * PRICE.output) / 1_000_000;
}

async function main() {
  // A API de modelos informa o tamanho da janela de contexto (max_input_tokens).
  // Melhor perguntar do que deixar o número fixo no código.
  const model = await client.models.retrieve(MODEL);
  const window = model.max_input_tokens ?? 0;
  console.log(`modelo: ${model.id} | janela de contexto: ${window.toLocaleString("pt-BR")} tokens`);
  console.log("comandos: /extrair <texto>  /limpar  /sair");

  const rl = readline.createInterface({ input: stdin, output: stdout });
  let totalCost = 0;

  while (true) {
    const line = (await rl.question("\nvocê> ")).trim();
    if (!line) continue;
    if (line === "/sair") break;

    if (line === "/limpar") {
      history.length = 0;
      console.log("(histórico apagado)");
      continue;
    }

    // /extrair é uma chamada INDEPENDENTE, com seu próprio system prompt.
    // Ela não entra no histórico: misturar as duas coisas faria o chat herdar
    // o papel de extrator (e vice-versa).
    if (line.startsWith("/extrair ")) {
      try {
        const ticket = await extract(line.slice("/extrair ".length));
        console.log(JSON.stringify(ticket, null, 2));
      } catch (err) {
        console.log(`(extração falhou: ${(err as Error).message})`);
      }
      continue;
    }

    history.push({ role: "user", content: line });

    // Quantos tokens vamos enviar? Agora inclui system e as DEFINIÇÕES das
    // ferramentas: elas são texto que o modelo lê em toda chamada.
    const counted = await client.beta.messages.countTokens({ model: MODEL, system: SYSTEM, tools: TOOLS, messages: history });
    const pct = window ? ((counted.input_tokens / window) * 100).toFixed(3) : "?";
    console.log(`(enviando ${counted.input_tokens} tokens de contexto = ${pct}% da janela)`);

    const started = Date.now();
    let firstTokenAt = 0;

    // Tópico 3: um turno do usuário pode virar VÁRIAS chamadas à API (uma por
    // rodada de ferramenta). askWithTools faz o ciclo tool_use → tool_result e
    // vai empurrando cada rodada no `history`. Ver tools.ts.
    stdout.write("\nclaude> ");
    const { message: msg, rounds, usage } = await askWithTools({
      client,
      system: SYSTEM,
      messages: history,
      onText: (delta) => {
        if (!firstTokenAt) firstTokenAt = Date.now(); // marca o TTFT
        stdout.write(delta);
      },
      onToolCall: (name, input) => console.log(`\n  → ${name}(${preview(input)})`),
      onToolResult: (r) =>
        console.log(`  ← ${r.is_error ? "ERRO " : ""}${preview(typeof r.content === "string" ? r.content : "", 80)}`),
    });

    // Se askWithTools desfez as rodadas (recusa, ou argumento de ferramenta cortado),
    // o último item é a pergunta do usuário sem resposta: tira ela também.
    if (history.at(-1)?.role === "user") history.pop();

    // stop_reason diz POR QUE a geração parou. Sempre cheque antes de confiar.
    //   end_turn   → terminou normalmente
    //   max_tokens → cortado no meio (aumente max_tokens ou peça resposta menor)
    //   refusal    → o modelo recusou
    if (msg.stop_reason === "refusal") {
      console.log("\n(o modelo recusou a mensagem)");
      continue;
    }
    if (msg.stop_reason === "max_tokens") {
      console.log("\n(resposta cortada: atingiu max_tokens)");
    }

    // Custo do turno = soma de TODAS as rodadas + buscas web (cobradas à parte).
    const turnCost = cost(usage.input, usage.output) + usage.webSearches * PRICE.webSearch;
    totalCost += turnCost;
    console.log(
      `\n\n[rodadas ${rounds} | in ${usage.input} | out ${usage.output} | buscas ${usage.webSearches} | ` +
        `1º token ${firstTokenAt ? firstTokenAt - started : "-"}ms | total ${Date.now() - started}ms | ` +
        `$${turnCost.toFixed(5)} | sessão $${totalCost.toFixed(4)} | stop=${msg.stop_reason}]`,
    );
  }
  rl.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
