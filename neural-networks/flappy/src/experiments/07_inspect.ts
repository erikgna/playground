// =============================================================================
// 07 — Abrir a caixa. Carrega out/champion.json (gerado por `npm run ga`) e
// olha para dentro da rede treinada:
//
//   npm run ga && npm run inspect
//
//  0. Os pesos crus de cada camada. Pesos grandes (em módulo) = entradas que
//     a rede considera importantes.
//  1. A superfície de decisão: p(bater) em função de (dy até o vão, vy), com
//     as outras entradas fixas. É um "mapa" de quando a rede bate as asas.
//     Se for uma linha mais ou menos reta, a rede redescobriu uma regra
//     linear, e por isso uma rede sem camada oculta também funciona (exp. 03).
//  2. Onde ela morre: o salto vertical entre o cano que acabou de passar e o
//     cano em que bateu, comparado com a frequência desse salto em geral.
//     Se as mortes se concentram em certos saltos, o limite está na política
//     reativa, não no otimizador: o oráculo vence esses mesmos percursos
//     planejando adiante.
// =============================================================================
import { readFileSync } from 'node:fs';
import { argNum, saveOutput } from '../cli.js';
import { DEFAULT_GAME, Game } from '../game.js';
import { FULL } from '../features.js';
import { MLP, sigmoid } from '../nn.js';

saveOutput(); // copia tudo o que for impresso para results/ (desligue com --save=0)

const saved = JSON.parse(readFileSync('out/champion.json', 'utf8')) as { sizes: number[]; params: number[] };
// Este script assume as 5 entradas completas (FULL). Um campeão exportado do
// visualizador com entradas mínimas (2) daria números sem sentido aqui.
if (saved.sizes[0] !== FULL.size) {
  console.log(`out/champion.json has ${saved.sizes[0]} inputs; inspect only supports the ${FULL.size} full inputs.`);
  process.exit(1);
}
const net = new MLP(saved.sizes);
const params = Float64Array.from(saved.params);
const c = DEFAULT_GAME;

// --- 0. pesos crus ------------------------------------------------------------
// Uma linha por neurônio; colunas = peso de cada entrada, e por último o viés.
console.log(`network ${net.sizes.join('-')}\n`);
const names = ['y', 'vy', 'dx', 'dy1', 'dy2'];
let off = 0;
for (let l = 0; l < net.layers; l++) {
  const nin = net.sizes[l]!;
  const nout = net.sizes[l + 1]!;
  console.log(`layer ${l} weights (rows = neurons, cols = ${l === 0 ? names.join(' ') : 'hidden'} | bias)`);
  for (let o = 0; o < nout; o++) {
    const w = Array.from({ length: nin }, (_, i) => params[off + o * nin + i]!.toFixed(2).padStart(7)).join('');
    console.log(`  n${o}: ${w}  | ${params[off + nout * nin + o]!.toFixed(2).padStart(6)}`);
  }
  off += nout * nin + nout;
}

// --- 1. superfície de decisão ---------------------------------------------------
// Linhas: dy1 de +0,3 a -0,3. Cuidado com o sinal: dy = gapY - y e o y cresce
// para baixo, então dy > 0 significa que o vão está ABAIXO do pássaro.
// Colunas: vy de -8 (subindo rápido) a +12 (caindo na velocidade máxima).
// As demais entradas ficam fixas: y no meio da tela, cano a 30% da largura.
console.log('\np(flap) — rows: dy1 = (gapY - y)/H, cols: vy (px/frame).  y=0.5, dx=0.3, dy2=dy1');
console.log('  #: >0.9   +: 0.5-0.9   .: 0.1-0.5   (blank): <0.1');
const vys = Array.from({ length: 21 }, (_, i) => -8 + i);
console.log('          ' + vys.map((v) => (v % 4 === 0 ? String(v).padStart(3) : '   ')).join(''));
for (let dy = 0.3; dy >= -0.3001; dy -= 0.04) {
  const row = vys.map((vy) => {
    const p = sigmoid(net.predict(params, [0.5, vy / c.maxFallSpeed, 0.3, dy, dy]));
    return p > 0.9 ? '  #' : p > 0.5 ? '  +' : p > 0.1 ? '  .' : '   ';
  });
  console.log(`${dy.toFixed(2).padStart(7)} ${dy > 0.001 ? 'v' : dy < -0.001 ? '^' : '='} ${row.join('')}`);
}
console.log('  (v = gap is below the bird, ^ = gap is above)');

// --- 2. análise das mortes ------------------------------------------------------
// Para cada "transição" (passar de um cano para o próximo), medimos o salto
// vertical entre os dois vãos e o colocamos em uma faixa (bin). Contamos
// quantas transições de cada faixa aconteceram (`seen`) e em quantas o pássaro
// morreu (`deaths`). Taxa de morte = deaths / seen.
const N = argNum('seeds', 300);
const bins = [-330, -200, -100, 0, 100, 200, 330]; // limites das faixas, em px
const binOf = (d: number) => Math.max(0, bins.findIndex((b, i) => d >= b && d < (bins[i + 1] ?? Infinity)));
const deaths = new Array(bins.length - 1).fill(0);
const seen = new Array(bins.length - 1).fill(0);
let solved = 0;
for (let s = 0; s < N; s++) {
  const g = new Game(c, 800_000_000 + s); // sementes novas, diferentes do treino e do teste
  let prevGap = c.height / 2;
  let target = g.upcoming()[0];
  while (g.alive) {
    g.step(net.predict(params, FULL.observe(g)) > 0);
    const next = g.upcoming()[0];
    if (next !== target) {
      // Acabou de passar por `target`; o salto até o novo alvo é uma "transição".
      seen[binOf(target.gapY - next.gapY)]++;
      prevGap = target.gapY;
      target = next;
    }
  }
  if (g.truncated) solved++;
  else deaths[binOf(prevGap - target.gapY)]++;
}
console.log(`\ndeaths over ${N} fresh courses (${solved} survived to the cap)`);
console.log('jump to next gap (px, + = next gap is HIGHER)   transitions   deaths   death rate');
for (let i = 0; i < bins.length - 1; i++) {
  const rate = seen[i] ? (deaths[i] / seen[i]) * 100 : 0;
  console.log(`  [${String(bins[i]).padStart(4)}, ${String(bins[i + 1]).padStart(4)})${' '.repeat(28)}${String(seen[i]).padStart(8)}  ${String(deaths[i]).padStart(7)}   ${rate.toFixed(2).padStart(7)}%`);
}
