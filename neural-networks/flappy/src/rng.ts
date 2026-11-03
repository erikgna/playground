// =============================================================================
// rng.ts — Aleatoriedade com semente (seed).
//
// O QUE É: um "gerador de números pseudoaleatórios" (PRNG, em inglês). Ele
// produz uma sequência de números que PARECE aleatória, mas que é totalmente
// determinada por um número inicial chamado SEMENTE (seed).
//
// POR QUE PRECISAMOS DISSO: todo experimento aqui precisa ser reproduzível.
// Mesma semente -> mesmos canos no jogo, mesmos pesos iniciais da rede, mesmas
// mutações. Assim, se um resultado parecer estranho, dá para rodar de novo e
// obter exatamente a mesma coisa para investigar.
//
// O Math.random() do JavaScript NÃO aceita semente (cada execução dá números
// diferentes), então usamos o mulberry32: um PRNG minúsculo de 32 bits. É bom
// o suficiente para simulação, mas NÃO serve para criptografia.
// =============================================================================

// Um Rng é simplesmente uma função que, a cada chamada, devolve um número
// "uniforme" em [0, 1): qualquer valor entre 0 (inclusive) e 1 (exclusive),
// todos com a mesma chance.
export type Rng = () => number;

// Cria um gerador a partir de uma semente. O estado interno é só a variável
// `a`; cada chamada a avança e embaralha os bits dela.
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0; // `>>> 0` força o número a ser um inteiro sem sinal de 32 bits
  return () => {
    // As linhas abaixo são a receita padrão do mulberry32: somar uma constante
    // e misturar os bits com deslocamentos (>>>), XOR (^) e multiplicações de
    // 32 bits (Math.imul). Não é preciso entender cada operação: o importante
    // é que o resultado é determinístico e bem espalhado.
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    // Divide por 2^32 para transformar o inteiro de 32 bits em um valor em [0, 1).
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Box-Muller: transforma dois números uniformes em um número com distribuição
// NORMAL padrão N(0, 1), a famosa "curva de sino": a maioria dos valores fica
// perto de 0, e valores longe de 0 (como ±3) são raros.
//
// Usamos a normal para: (1) sortear os pesos iniciais da rede e (2) sortear o
// tamanho das mutações no algoritmo genético. Mudanças pequenas são comuns e
// mudanças grandes são raras, que é o comportamento que queremos.
//
// u não pode ser 0, senão log(0) = -Infinito.
export function gaussian(rng: Rng): number {
  let u = 0;
  while (u === 0) u = rng();
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Inteiro aleatório de 31 bits. Serve para derivar novas sementes a partir de
// um gerador (por exemplo, uma semente diferente para cada jogo ou cada
// execução), mantendo tudo reproduzível a partir da semente original.
export function randInt(rng: Rng): number {
  return Math.floor(rng() * 0x7fffffff);
}
