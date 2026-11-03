// =============================================================================
// tokens.ts — Tópico 1.1: Tokens, custo e limites
//
// Conta tokens de pares de textos com a API de contagem (gratuita: ela NÃO
// gera resposta, só tokeniza) e mostra quanto cada um custaria como entrada.
// Responde aos 3 exercícios do tópico 1.1:
//   1. português vs inglês
//   2. JSON formatado vs minificado
//   3. números escritos de formas diferentes
//
// Rodar:  npm run tokens      (precisa de ANTHROPIC_API_KEY no ambiente)
// =============================================================================

import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-5-5";

// Preço de ENTRADA do Claude Opus 5.5: US$ 4 por 1 milhão de tokens.
// (Saída custa US$ 20/milhão — 5x mais. Por isso respostas longas pesam no custo.)
const INPUT_PRICE_PER_MTOK = 4;

// O client lê a chave da variável de ambiente ANTHROPIC_API_KEY sozinho.
const client = new Anthropic();

// Conta quantos tokens um texto vira quando enviado como mensagem de usuário.
// Observação: o número inclui alguns tokens fixos de "moldura" da mensagem
// (marcadores de papel etc.), então nunca é zero mesmo para texto vazio.
// Para COMPARAR textos isso não importa: a moldura é igual nos dois lados.
async function countTokens(text: string): Promise<number> {
  const res = await client.messages.countTokens({
    model: MODEL,
    messages: [{ role: "user", content: text }],
  });
  return res.input_tokens;
}

// Quanto custaria enviar esses tokens 1 milhão de vezes? Escala ajuda a ver a
// diferença: frações de centavo por chamada viram dinheiro de verdade em produção.
//   custo de 1 chamada  = tokens × preço / 1.000.000
//   custo de 1M chamadas = tokens × preço   (o 1.000.000 se cancela)
function costPerMillionCalls(tokens: number): string {
  return `US$ ${(tokens * INPUT_PRICE_PER_MTOK).toLocaleString("pt-BR")}`;
}

// Cada experimento compara variações do "mesmo conteúdo".
const experiments: { title: string; variants: Record<string, string> }[] = [
  {
    // Exercício 1: o tokenizer foi treinado majoritariamente com inglês, então
    // palavras em português costumam se quebrar em mais pedaços.
    title: "Idioma: o mesmo parágrafo em PT e EN",
    variants: {
      pt: "A janela de contexto é o número máximo de tokens que o modelo consegue considerar de uma vez, somando a entrada e a saída.",
      en: "The context window is the maximum number of tokens the model can consider at once, adding up input and output.",
    },
  },
  {
    // Exercício 2: espaços, quebras de linha e indentação também viram tokens.
    // Mandar JSON minificado para o modelo é economia de graça.
    title: "Espaço em branco: JSON formatado vs minificado",
    variants: (() => {
      const data = {
        cliente: { nome: "Ana Lima", email: "ana@exemplo.com" },
        plano: "pro",
        pedidos: [{ id: 1, valor: 129.9 }, { id: 2, valor: 49.9 }],
      };
      return {
        formatado: JSON.stringify(data, null, 2),
        minificado: JSON.stringify(data),
      };
    })(),
  },
  {
    // Exercício 3: números são quebrados em grupos de dígitos; por extenso
    // vira várias palavras. O formato muda o custo (e a facilidade de o modelo
    // fazer contas com ele).
    title: "Números: o mesmo valor em três formatos",
    variants: {
      digitos: "1234567",
      pontuado: "1.234.567",
      extenso: "um milhão duzentos e trinta e quatro mil quinhentos e sessenta e sete",
    },
  },
];

for (const exp of experiments) {
  console.log(`\n== ${exp.title} ==`);
  for (const [name, text] of Object.entries(exp.variants)) {
    const tokens = await countTokens(text);
    // chars/token é uma métrica útil: em inglês fica perto de ~4; quanto menor,
    // mais "caro" é aquele tipo de texto.
    const ratio = (text.length / tokens).toFixed(2);
    console.log(
      `${name.padEnd(11)} ${String(tokens).padStart(4)} tokens | ` +
        `${String(text.length).padStart(4)} chars | ${ratio} chars/token | ` +
        `1M chamadas = ${costPerMillionCalls(tokens)}`,
    );
  }
}
