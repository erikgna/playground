// =============================================================================
// 03 — Ablação: mudar UM botão de cada vez, com 10 execuções independentes cada.
//
// "Ablação" vem da medicina (remover uma parte): tiramos ou alteramos uma peça
// do algoritmo e medimos o efeito. Mudando uma coisa por vez, sabemos que a
// diferença no resultado veio daquela coisa.
//
// Uma única execução do algoritmo genético é uma anedota (o 02 mostra o quanto
// ela é ruidosa). Aqui, cada linha é a MEDIANA de --runs execuções com
// sementes diferentes, e "teste" é sempre o conjunto de sementes reservadas.
//
//   npm run ablation                    # todos os grupos (~2,5 min)
//   npm run ablation -- --only=hidden   # só um grupo
//
// Colunas:
//   solved       execuções cujo campeão sobreviveu a todos os percursos de
//                treino por 3 gerações seguidas
//   med gens     mediana da geração da primeira solução (execuções que nunca
//                resolveram contam como o limite)
//   med frames   mediana de frames simulados até parar: o custo real
//   test solved  mediana da % de percursos de teste que o campeão final sobrevive
//   test mean    mediana da média de canos nos percursos de teste (máx. ≈136)
// =============================================================================
import { argNum, argStr, saveOutput } from '../cli.js';
import { FULL } from '../features.js';
import type { GAConfig } from '../neuroevolution.js';
import { pct, runMany } from './harness.js';

saveOutput(); // copia tudo o que for impresso para results/ (desligue com --save=0)

const RUNS = argNum('runs', 10);
const GENS = argNum('gens', 150);
const only = argStr('only', '');

// Cada variante muda só um aspecto em relação ao padrão (DEFAULT_GA em
// neuroevolution.ts e rede 5-6-1). `hidden` = tamanhos das camadas ocultas.
const V: { group: string; label: string; hidden?: number[]; ga?: Partial<GAConfig> }[] = [
  { group: 'baseline', label: 'defaults (5-6-1, pop 50, 2 eps)' },

  // Tamanho da rede.
  { group: 'hidden', label: 'no hidden layer (5-1)', hidden: [] },
  { group: 'hidden', label: '5-2-1', hidden: [2] },
  { group: 'hidden', label: '5-16-1', hidden: [16] },
  { group: 'hidden', label: '5-32-1', hidden: [32] },
  { group: 'hidden', label: '5-16-16-1', hidden: [16, 16] },

  // Quantas partidas cada indivíduo joga por geração (menos ruído, mais custo).
  { group: 'episodes', label: '1 course / eval', ga: { episodes: 1 } },
  { group: 'episodes', label: '5 courses / eval', ga: { episodes: 5 } },
  { group: 'episodes', label: '10 courses / eval', ga: { episodes: 10 } },

  // Tamanho da população.
  { group: 'population', label: 'pop 10', ga: { popSize: 10 } },
  { group: 'population', label: 'pop 200', ga: { popSize: 200 } },

  // Mutação: tamanho do ruído e fração de pesos mutados.
  { group: 'mutation', label: 'std 0.05', ga: { mutationStd: 0.05 } },
  { group: 'mutation', label: 'std 2.0', ga: { mutationStd: 2 } },
  { group: 'mutation', label: 'rate 1.0 (every weight)', ga: { mutationRate: 1 } },

  // Seleção: elitismo, força do torneio, cruzamento.
  { group: 'selection', label: 'no elitism', ga: { elite: 0 } },
  { group: 'selection', label: 'tournament 1 (= random)', ga: { tournament: 1 } },
  { group: 'selection', label: 'tournament 10', ga: { tournament: 10 } },
  { group: 'selection', label: 'no crossover', ga: { crossover: false } },

  // Como a aptidão é calculada, e se os percursos de treino mudam.
  { group: 'fitness', label: 'frames only (no shaping)', ga: { fitness: 'frames' } },
  { group: 'courses', label: 'fixed courses (never change)', ga: { seedMode: 'fixed' } },
];

console.log(`${RUNS} runs per row, cap ${GENS} generations\n`);
console.log('group       variant                          solved  med gens  med frames  test solved  test mean');
for (const v of V) {
  if (only && v.group !== only && v.group !== 'baseline') continue;
  const s = runMany({ obs: FULL, hidden: v.hidden, ga: v.ga, runs: RUNS, gens: GENS });
  console.log(
    `${v.group.padEnd(11)} ${v.label.padEnd(32)} ${`${s.solved}/${RUNS}`.padStart(6)}  ${String(s.medGens).padStart(8)}  ${(s.medFrames / 1e6).toFixed(2).padStart(9)}M  ${pct(s.testSolved[0]!).padStart(11)}  ${s.testMean[0]!.toFixed(1).padStart(9)}`,
  );
}
