// =============================================================================
// 05 — Generalização. Treinar em uma versão do jogo e testar em outras.
//
//   npm run generalize
//
// GENERALIZAR = funcionar bem em situações que não apareceram no treino.
//
// A rede aprendeu uma função de (y, vy, dx, dy). Se a física mudar (mais
// gravidade, vão menor, canos mais rápidos), as MESMAS entradas passam a pedir
// ações diferentes. Ela continua funcionando?
//
// Segunda pergunta: o 03 mostrou que o "test solved" empaca em 80–90%.
// Hipótese: a aptidão SATURA. Quando os campeões chegam ao limite de frames,
// todos empatam, e a seleção não consegue distinguir uma rede confiável em 99%
// de uma confiável em 99,9%. Treinar em um jogo MAIS DIFÍCIL (vão menor) mantém
// o sinal de aptidão útil por mais tempo. Isso se transfere para o jogo fácil?
//
// Saída: uma tabela com linhas = jogo de treino e colunas = jogo de teste.
// =============================================================================
import { argNum, saveOutput } from '../cli.js';
import { DEFAULT_GAME, type GameConfig } from '../game.js';
import { FULL } from '../features.js';
import { pct, runMany } from './harness.js';

saveOutput(); // copia tudo o que for impresso para results/ (desligue com --save=0)

const RUNS = argNum('runs', 8);
const GENS = argNum('gens', 150);
// Atalho: cria uma configuração igual à padrão, exceto pelos campos dados.
const G = (o: Partial<GameConfig>): GameConfig => ({ ...DEFAULT_GAME, ...o });

// Variantes de TESTE (colunas).
const tests: [string, GameConfig][] = [
  ['default', DEFAULT_GAME],
  ['gap 120', G({ pipeGap: 120 })],
  ['gap 100', G({ pipeGap: 100 })],
  ['gravity 0.8', G({ gravity: 0.8 })],
  ['gravity 0.4', G({ gravity: 0.4 })],
  ['speed 4', G({ pipeSpeed: 4 })],
  ['spacing 180', G({ pipeSpacing: 180 })],
];
// Variantes de TREINO (linhas).
const trains: [string, GameConfig][] = [
  ['train default', DEFAULT_GAME],
  ['train gap 120', G({ pipeGap: 120 })],
  ['train gap 100', G({ pipeGap: 100 })],
  ['train speed 4', G({ pipeSpeed: 4 })],
  ['train spacing 180', G({ pipeSpacing: 180 })],
];

console.log(`${RUNS} runs per row. Cells = median % of held-out courses survived.\n`);
console.log(''.padEnd(18) + tests.map(([n]) => n.padStart(12)).join(''));
for (const [name, trainGame] of trains) {
  const s = runMany({ obs: FULL, trainGame, testGames: tests.map(([, g]) => g), runs: RUNS, gens: GENS });
  console.log(name.padEnd(18) + s.testSolved.map((x) => pct(x).padStart(12)).join('') + `   (${s.solved}/${RUNS} solved training)`);
}
