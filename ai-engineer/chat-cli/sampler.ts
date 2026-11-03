// =============================================================================
// sampler.ts — Tópico 1.3: Sampling (temperature, top-p, top-k)
//
// Simula o ÚLTIMO passo da geração de um LLM: dado um conjunto de logits
// (pontuações cruas) para o próximo token, transforma em probabilidades e
// sorteia um token. Não usa API nenhuma: é só matemática.
//
// Rodar:  npm run sampler
//
// Lembre do modelo mental do tópico 1:
//   tokens ──modelo──▶ logits ──softmax(T)──▶ probabilidades ──corte (top-k/top-p)──▶ sorteio
// =============================================================================

// Logits inventados para o próximo token depois de "O céu está ...".
// Quanto maior o número, mais o modelo "gosta" do token. Os valores em si não
// são probabilidades (podem ser negativos, não somam 1); o softmax resolve isso.
const LOGITS: Record<string, number> = {
  azul: 5.0,
  nublado: 3.8,
  limpo: 3.2,
  escuro: 2.5,
  lindo: 2.0,
  verde: -1.0, // improvável
  pizza: -4.0, // absurdo, mas NUNCA tem probabilidade zero no softmax
};

// Um par [token, valor]. Usamos arrays em vez de objetos para manter a ordem
// e facilitar ordenar/cortar.
type Dist = [token: string, value: number][];

// -----------------------------------------------------------------------------
// softmax com temperature
//
//   p_i = exp(z_i / T) / Σ_j exp(z_j / T)
//
// - Dividir por T < 1 AUMENTA a diferença entre os logits → o favorito fica
//   ainda mais favorito (T → 0 vira "greedy": sempre o mais provável).
// - Dividir por T > 1 DIMINUI a diferença → distribuição mais achatada, tokens
//   improváveis ganham chance ("criatividade", e também mais erro).
// -----------------------------------------------------------------------------
function softmax(logits: Dist, temperature: number): Dist {
  const scaled = logits.map(([t, z]) => [t, z / temperature] as [string, number]);

  // Truque de estabilidade numérica: subtrair o maior valor antes do exp.
  // Matematicamente o resultado é o mesmo (o fator se cancela na divisão),
  // mas evita exp(1000) = Infinity quando T é muito pequeno.
  const max = Math.max(...scaled.map(([, z]) => z));
  const exps = scaled.map(([t, z]) => [t, Math.exp(z - max)] as [string, number]);

  const sum = exps.reduce((acc, [, e]) => acc + e, 0);
  return exps.map(([t, e]) => [t, e / sum]); // agora soma 1
}

// Depois de cortar candidatos, as probabilidades restantes não somam mais 1.
// Renormalizar = dividir cada uma pela soma, para voltar a ser uma distribuição.
function renormalize(probs: Dist): Dist {
  const total = probs.reduce((acc, [, p]) => acc + p, 0);
  return probs.map(([t, p]) => [t, p / total]);
}

// -----------------------------------------------------------------------------
// top-k: mantém só os k tokens mais prováveis.
// Problema: k é fixo. Se a distribuição for muito concentrada, k=5 ainda deixa
// lixo passar; se for muito espalhada, k=5 corta opções boas.
// -----------------------------------------------------------------------------
function topK(probs: Dist, k: number): Dist {
  const sorted = [...probs].sort((a, b) => b[1] - a[1]);
  return renormalize(sorted.slice(0, k));
}

// -----------------------------------------------------------------------------
// top-p (nucleus sampling): ordena do mais provável para o menos provável e
// mantém o MENOR conjunto cuja soma atinge p. O número de candidatos se adapta
// à forma da distribuição, por isso é o padrão na indústria.
// -----------------------------------------------------------------------------
function topP(probs: Dist, p: number): Dist {
  const sorted = [...probs].sort((a, b) => b[1] - a[1]);
  const kept: Dist = [];
  let acc = 0;
  for (const item of sorted) {
    kept.push(item);
    acc += item[1];
    if (acc >= p) break; // já cobrimos p da massa de probabilidade: corta a cauda
  }
  return renormalize(kept);
}

// -----------------------------------------------------------------------------
// Sorteio ponderado: imagine uma régua de 0 a 1 dividida em fatias do tamanho
// de cada probabilidade. Sorteamos um ponto na régua e vemos em que fatia caiu.
// -----------------------------------------------------------------------------
function sample(probs: Dist): string {
  let r = Math.random();
  for (const [t, p] of probs) {
    r -= p;
    if (r <= 0) return t;
  }
  return probs[probs.length - 1][0]; // proteção contra erro de arredondamento
}

// Roda o sorteio n vezes e mostra a frequência de cada token.
// Com n grande, a frequência se aproxima da probabilidade.
function run(label: string, probs: Dist, n = 10_000) {
  const counts: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const t = sample(probs);
    counts[t] = (counts[t] ?? 0) + 1;
  }
  const row = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([t, c]) => `${t} ${((c / n) * 100).toFixed(1)}%`)
    .join(" | ");
  console.log(`${label.padEnd(22)} -> ${row}`);
}

const entries = Object.entries(LOGITS);

// 1) Efeito da temperature (sem corte nenhum).
//    Repare em "pizza": aparece com T alto, porque o softmax nunca zera nada.
console.log("== temperature ==");
for (const t of [0.1, 0.5, 1.0, 1.5, 3.0]) {
  run(`T=${t.toFixed(1)}`, softmax(entries, t));
}

// 2) Efeito do top-p com T fixo em 1.0.
//    Com p=0.9 a cauda (verde, pizza) é cortada: o absurdo vira impossível.
console.log("\n== top-p (T=1.0) ==");
for (const p of [0.5, 0.9, 1.0]) {
  run(`T=1.0 top_p=${p.toFixed(2)}`, topP(softmax(entries, 1.0), p));
}

// 3) Efeito do top-k com T fixo em 1.0 (exercício do tópico 1.3).
//    Compare com o top-p: k=3 aqui dá resultado parecido com p=0.9, mas só
//    porque esta distribuição específica tem 3 tokens "bons".
console.log("\n== top-k (T=1.0) ==");
for (const k of [1, 3, 5]) {
  run(`T=1.0 top_k=${k}`, topK(softmax(entries, 1.0), k));
}

// 4) Distribuição quase empatada (outro exercício do tópico 1.3).
//    Mesmo com T baixo, "azul" e "nublado" continuam disputando: temperature
//    baixa NÃO garante saída determinística quando o modelo está em dúvida.
console.log("\n== quase empate (azul 3.0 vs nublado 2.9) ==");
const tie: Dist = [["azul", 3.0], ["nublado", 2.9], ["limpo", 1.0]];
for (const t of [1.0, 0.5, 0.2]) {
  run(`T=${t.toFixed(1)}`, softmax(tie, t));
}

// Lembrete prático (tópico 1.3, "O que isso significa nos modelos atuais"):
// nos modelos Claude atuais você NÃO pode mais passar temperature/top_p/top_k
// (a API devolve 400). Este simulador existe para você entender POR QUE a
// saída varia — e por isso projetar para não-determinismo (structured output,
// evals), em vez de tentar "travar" a saída com temperature 0.
