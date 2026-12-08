// =============================================================================
// tools.ts — Tópico 3: Ferramentas
//
// O modelo não executa nada. Ele só PEDE ("busque o pedido 1001").
// Este arquivo executa, devolve o resultado e chama o modelo de novo:
//
//   pergunta → modelo → pedido → executa → resultado → modelo → ...
//                                          até o modelo terminar (end_turn)
//
//   npm run ask -- "qual o status do pedido 1001?"
//   npm run ask -- "compare os pedidos 1001 e 1002"     # duas buscas de uma vez
//   npm run ask -- "onde está o pedido 9999?"           # pedido que não existe
//   npm run ask -- "quanto é 17 x 23?"                  # não precisa de ferramenta
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";

// "Banco de dados" de mentira. Num app real, seria seu banco ou sua API.
const ORDERS: Record<string, { status: string; total: number; previsao: string }> = {
  "1001": { status: "enviado", total: 189.9, previsao: "2026-11-14" },
  "1002": { status: "aguardando pagamento", total: 49.9, previsao: "—" },
};

// --- 1. Descrição da ferramenta -----------------------------------------------
// O modelo só vê isto: nome, descrição e o que a ferramenta recebe.
// Ele NÃO vê o código. A descrição diz o que faz e QUANDO usar.
const TOOLS: Anthropic.Tool[] = [
  {
    name: "buscar_pedido",
    description:
      "Busca um pedido da loja pelo número e devolve status, valor total e previsão de entrega. " +
      "Use sempre que o usuário perguntar sobre um pedido específico; não chute o status.",
    strict: true, // garante que o pedido do modelo segue o formato abaixo
    input_schema: {
      type: "object",
      properties: { id: { type: "string", description: "Número do pedido, só dígitos. Ex.: 1001" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

// --- 2. Execução -----------------------------------------------------------------
// Se o pedido não existe, não quebramos o programa: devolvemos um erro com uma
// dica (`is_error: true`). O modelo lê e decide o que fazer.
function runTool(call: Anthropic.ToolUseBlock): Anthropic.ToolResultBlockParam {
  const { id } = call.input as { id: string };
  const order = ORDERS[id];
  console.log(`  → ${call.name}(${JSON.stringify(call.input)})${order ? "" : "  ✗ não encontrado"}`);
  return order
    ? { type: "tool_result", tool_use_id: call.id, content: JSON.stringify(order) }
    : { type: "tool_result", tool_use_id: call.id, is_error: true, content: `Pedido ${id} não existe. Pedidos válidos têm 4 dígitos.` };
}

// --- 3. O ciclo: perguntar → executar → devolver → repetir -----------------------
async function ask(question: string) {
  const client = new Anthropic();
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];

  for (let round = 1; round <= 5; round++) { // no máximo 5 rodadas, para não rodar para sempre
    const msg = await client.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "low" },
      tools: TOOLS,
      messages,
    });
    console.log(`rodada ${round}: stop=${msg.stop_reason} | in ${msg.usage.input_tokens} | out ${msg.usage.output_tokens}`);

    // Guarda a resposta INTEIRA no histórico.
    // O modelo não tem memória: a cada rodada reenviamos tudo.
    messages.push({ role: "assistant", content: msg.content });

    // Não pediu ferramenta? Então terminou: mostra a resposta.
    if (msg.stop_reason !== "tool_use") {
      for (const b of msg.content) if (b.type === "text") console.log(`\n${b.text}`);
      return;
    }

    // Executa CADA pedido e devolve todos os resultados juntos.
    const calls = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    messages.push({ role: "user", content: calls.map(runTool) });
  }
  console.log("limite de rodadas atingido");
}

const question = process.argv.slice(2).join(" ");
if (!question) console.log('uso: npm run ask -- "qual o status do pedido 1001?"');
else await ask(question);
