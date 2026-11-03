// =============================================================================
// 05b — Antes de culpar a rede por 0% em uma variante do jogo: essa variante
// sequer tem solução? Roda o oráculo exato nas N primeiras sementes de teste
// de cada variante, mais a regra escrita à mão como referência.
//
//   npm run oracle-variants                # 10 sementes (~1–2 min)
//   npm run oracle-variants -- --seeds=30
//
// "n/a (off grid)" = a física dessa variante não cabe na grade exata do
// oráculo (ver oracle.ts), então ele se recusa a responder em vez de aproximar.
// =============================================================================
import { argNum, saveOutput } from '../cli.js';
import { DEFAULT_GAME, type GameConfig } from '../game.js';
import { beatable } from '../oracle.js';
import { heuristic } from '../policies.js';
import { evaluate, TEST_SEEDS } from '../sim.js';
import { pct } from './harness.js';

saveOutput(); // copia tudo o que for impresso para results/ (desligue com --save=0)

const N = argNum('seeds', 10);
const G = (o: Partial<GameConfig>): GameConfig => ({ ...DEFAULT_GAME, ...o });
const variants: [string, GameConfig][] = [
  ['default', DEFAULT_GAME],
  ['gap 120', G({ pipeGap: 120 })],
  ['gap 100', G({ pipeGap: 100 })],
  ['gravity 0.8', G({ gravity: 0.8 })],
  ['gravity 0.4', G({ gravity: 0.4 })],
  ['speed 4', G({ pipeSpeed: 4 })],
  ['spacing 180', G({ pipeSpacing: 180 })],
];
const seeds = TEST_SEEDS.slice(0, N);
console.log(`first ${N} test seeds\n`);
console.log('variant        oracle beatable   heuristic solved');
for (const [name, g] of variants) {
  let ok: string;
  try {
    ok = `${seeds.filter((s) => beatable(s, g).beatable).length}/${N}`;
  } catch (e) {
    ok = 'n/a (off grid)';
  }
  console.log(`${name.padEnd(14)} ${ok.padStart(15)}   ${pct(evaluate(heuristic(), seeds, g).solvedFrac).padStart(16)}`);
}
