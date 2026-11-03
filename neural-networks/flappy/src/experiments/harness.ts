// =============================================================================
// harness.ts — Laço compartilhado pelos experimentos com várias execuções.
//
// Treina N vezes com sementes diferentes, avalia cada campeão no conjunto de
// teste reservado e devolve MEDIANAS. Usamos mediana (e não média) porque uma
// execução muito sortuda ou muito azarada não deve distorcer o resultado.
// =============================================================================
import { DEFAULT_GAME, type GameConfig } from '../game.js';
import type { Observer } from '../features.js';
import { evolve, type GAConfig } from '../neuroevolution.js';
import { MLP } from '../nn.js';
import { evaluate, median, netPolicy, TEST_SEEDS } from '../sim.js';

// O que treinar e como testar.
export interface RunSpec {
  hidden?: number[]; // tamanhos das camadas ocultas (padrão: [6])
  obs: Observer;
  ga?: Partial<GAConfig>;
  trainGame?: GameConfig; // jogo usado no treino (padrão: DEFAULT_GAME)
  testGames?: GameConfig[]; // padrão: [DEFAULT_GAME]
  testObs?: Observer; // padrão: o mesmo que obs
  runs: number; // quantas execuções independentes
  gens: number; // limite de gerações por execução
}

export interface RunSummary {
  solved: number; // quantas execuções resolveram o treino
  medGens: number; // mediana da geração da primeira solução
  medFrames: number; // mediana de frames simulados
  testSolved: number[]; // uma mediana por jogo de teste
  testMean: number[];
}

export function runMany(s: RunSpec): RunSummary {
  const net = new MLP([s.obs.size, ...(s.hidden ?? [6]), 1]);
  const testGames = s.testGames ?? [DEFAULT_GAME];
  const gens: number[] = [];
  const frames: number[] = [];
  const ts: number[][] = testGames.map(() => []);
  const tm: number[][] = testGames.map(() => []);
  let solved = 0;
  for (let run = 0; run < s.runs; run++) {
    const r = evolve({ net, obs: s.obs, seed: 1000 + run, game: s.trainGame, ga: { ...s.ga, generations: s.gens } });
    if (r.solvedAtGen !== null) solved++;
    gens.push(r.solvedAtGen ?? s.gens); // nunca resolveu = conta como o limite
    frames.push(r.framesUsed);
    testGames.forEach((g, i) => {
      const e = evaluate(netPolicy(net, r.champion, s.testObs ?? s.obs), TEST_SEEDS, g);
      ts[i]!.push(e.solvedFrac);
      tm[i]!.push(e.meanScore);
    });
  }
  return { solved, medGens: median(gens), medFrames: median(frames), testSolved: ts.map(median), testMean: tm.map(median) };
}

// Formata uma fração como porcentagem: 0.8 -> "80%".
export const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
