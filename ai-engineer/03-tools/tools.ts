// =============================================================================
// tools.ts — Tópico 3: Tool / Function Calling
//
// O modelo nunca executa nada. Ele só PEDE ("chame buscar_pedido com id 42").
// Quem executa é este arquivo, que devolve o resultado e chama o modelo de novo:
//
//   pergunta ──▶ modelo ──▶ tool_use ──▶ executa ──▶ tool_result ──▶ modelo ──▶ ...
//                                                          até stop_reason = end_turn
//
//   npm run ask -- "qual o status do pedido 1001?"
//   npm run ask -- "compare os pedidos 1001 e 1002"     # duas chamadas em paralelo
//   npm run ask -- "onde está o pedido 9999?"           # erro devolvido ao modelo
//   npm run ask -- "quanto é 17 x 23?"                  # não precisa de ferramenta
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";

// "Banco de dados" falso. Numa aplicação real, seria sua API ou seu banco.
const ORDERS: Record<string, { status: string; total: number; previsao: string }> = {
  "1001": { status: "enviado", total: 189.9, previsao: "2026-11-14" },
  "1002": { status: "aguardando pagamento", total: 49.9, previsao: "—" },
};

// --- 1. Definição da ferramenta ----------------------------------------------
// O modelo só vê isto: nome, descrição e schema. Não vê o código da função.
// A descrição diz o que faz, QUANDO usar e o que devolve.
const TOOLS: Anthropic.Tool[] = [
  {
    name: "buscar_pedido",
    description:
      "Busca um pedido da loja pelo número e devolve status, valor total e previsão de entrega. " +
      "Use sempre que o usuário perguntar sobre um pedido específico; não chute o status.",
    strict: true, // argumentos garantidos pelo schema (mesmo mecanismo do structured output)
    input_schema: {
      type: "object",
      properties: { id: { type: "string", description: "Número do pedido, só dígitos. Ex.: 1001" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

// --- 2. Execução --------------------------------------------------------------
// Erro esperado vira resultado com `is_error: true` e uma dica, não exceção:
// o modelo lê a mensagem e reage (pede outro id, avisa o usuário).
function runTool(call: Anthropic.ToolUseBlock): Anthropic.ToolResultBlockParam {
  const { id } = call.input as { id: string };
  const order = ORDERS[id];
  console.log(`  → ${call.name}(${JSON.stringify(call.input)})${order ? "" : "  ✗ não encontrado"}`);
  return order
    ? { type: "tool_result", tool_use_id: call.id, content: JSON.stringify(order) }
    : { type: "tool_result", tool_use_id: call.id, is_error: true, content: `Pedido ${id} não existe. Pedidos válidos têm 4 dígitos.` };
}

// --- 3. O ciclo ---------------------------------------------------------------
async function ask(question: string) {
  const client = new Anthropic();
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];

  for (let round = 1; round <= 5; round++) { // limite: um modelo confuso não roda para sempre
    const msg = await client.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "low" },
      tools: TOOLS,
      messages,
    });
    console.log(`rodada ${round}: stop=${msg.stop_reason} | in ${msg.usage.input_tokens} | out ${msg.usage.output_tokens}`);

    // A resposta INTEIRA volta para o histórico (tool_use e thinking inclusos).
    // A API é stateless: cada rodada reenvia tudo.
    messages.push({ role: "assistant", content: msg.content });

    if (msg.stop_reason !== "tool_use") {
      for (const b of msg.content) if (b.type === "text") console.log(`\n${b.text}`);
      return;
    }

    // Um tool_result para CADA tool_use, todos na mesma mensagem de role "user".
    const calls = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    messages.push({ role: "user", content: calls.map(runTool) });
  }
  console.log("limite de rodadas atingido");
}

const question = process.argv.slice(2).join(" ");
if (!question) console.log('uso: npm run ask -- "qual o status do pedido 1001?"');
else await ask(question);
