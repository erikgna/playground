// =============================================================================
// neuroevolution.ts — Abordagem 1: um algoritmo genético sobre os pesos da rede.
//
// IDEIA: imitar a evolução natural. Não há cálculo de gradiente nenhum.
// Cada "indivíduo" é uma rede (um vetor de pesos, o seu "genoma"). Os que
// jogam melhor têm mais chance de ter "filhos", que são cópias levemente
// alteradas deles. Depois de muitas gerações, a população fica boa no jogo,
// sem que ninguém tenha dito à rede COMO jogar.
//
// O laço é:
//
//   população de N vetores de pesos
//        │
//        ▼  joga com cada um  ──▶  aptidão (fitness): quanto tempo sobreviveu
//        │
//        ▼  mantém os melhores intactos (elitismo)
//        ▼  completa o resto com filhos de bons pais:
//              escolhe o pai por torneio ─▶ (opcional) cruzamento ─▶ mutação
//        │
//        └──────────── próxima geração ◀───────────┘
//
// Vocabulário:
//   - APTIDÃO (fitness): a "nota" de cada indivíduo. Aqui, frames sobrevividos.
//   - SELEÇÃO: decidir quem vira pai. Quem tem aptidão maior tem mais chance.
//   - ELITISMO: os k melhores passam para a próxima geração sem alteração,
//     para nunca perder a melhor solução encontrada até agora.
//   - TORNEIO: sorteia k indivíduos e o melhor deles vira pai. k maior =
//     "pressão seletiva" maior (só os muito bons se reproduzem).
//   - CRUZAMENTO (crossover): o filho pega cada peso do pai A ou do pai B,
//     como uma moeda para cada gene.
//   - MUTAÇÃO: soma um pequeno ruído aleatório a alguns pesos. É a fonte de
//     novidade: sem ela, nunca surge nada que não existia na população.
//   - GERAÇÃO: uma rodada completa de "avaliar todos -> criar a próxima população".
//
// Por que funciona aqui: a rede é minúscula (~50 parâmetros) e o sinal de
// aptidão é barato e sem ambiguidade. Por que não escala: uma mutação aleatória
// em um espaço de 10 milhões de dimensões quase nunca aponta "morro acima";
// já os gradientes apontam (ver reinforce.ts).
// =============================================================================

import { DEFAULT_GAME, type GameConfig } from './game.js';
import type { Observer } from './features.js';
import type { MLP } from './nn.js';
import { gaussian, mulberry32, randInt, type Rng } from './rng.js';
import { netPolicy, runEpisode, type EpisodeResult } from './sim.js';

// Os "botões" do algoritmo genético. O experimento 03 gira um de cada vez.
export interface GAConfig {
  popSize: number; // tamanho da população (quantas redes por geração)
  elite: number; // quantos melhores são copiados sem alteração para a próxima geração
  tournament: number; // pai = melhor de k indivíduos sorteados. k maior = mais pressão seletiva.
  mutationRate: number; // probabilidade de cada peso sofrer mutação
  mutationStd: number; // tamanho típico da mutação (desvio padrão do ruído)
  crossover: boolean; // usar cruzamento uniforme entre dois pais?
  episodes: number; // partidas por indivíduo por geração (aptidão = média delas)
  seedMode: 'fresh' | 'fixed'; // percursos novos a cada geração, ou sempre os mesmos
  fitness: 'frames' | 'shaped'; // como calcular a aptidão (ver fitnessOf abaixo)
  generations: number; // número máximo de gerações
}

export const DEFAULT_GA: GAConfig = {
  popSize: 50,
  elite: 2,
  tournament: 3,
  mutationRate: 0.2,
  mutationStd: 0.5,
  crossover: true,
  episodes: 2,
  seedMode: 'fresh',
  fitness: 'shaped',
  generations: 100,
};

// Como transformar o resultado de uma partida em uma nota.
//
// 'frames': sobreviver mais = melhor. Problema: na geração 0 quase todo pássaro
// morre no primeiro cano depois de mais ou menos o mesmo número de frames. Todos
// empatam, a "paisagem" fica plana e a seleção vira quase um sorteio.
//
// 'shaped' (aptidão "moldada"): também premia morrer PERTO do vão. Dois pássaros
// que bateram no cano 1 deixam de empatar: o que quase conseguiu fica na
// frente. Isso dá uma "pista" para a evolução seguir desde o começo.
export function fitnessOf(r: EpisodeResult, kind: GAConfig['fitness']): number {
  return kind === 'frames' ? r.frames : r.frames - 200 * r.gapDist;
}

// Seleção por torneio: sorteia k índices e devolve o de maior aptidão.
function tournamentPick(fit: number[], k: number, rng: Rng): number {
  let best = Math.floor(rng() * fit.length);
  for (let i = 1; i < k; i++) {
    const c = Math.floor(rng() * fit.length);
    if (fit[c]! > fit[best]!) best = c;
  }
  return best;
}

// Um passo de geração: (população, aptidões) -> próxima população.
// Exportado separadamente para que o visualizador no navegador possa avançar
// as gerações enquanto desenha cada frame.
export function nextGeneration(pop: Float64Array[], fit: number[], cfg: GAConfig, rng: Rng): Float64Array[] {
  // Ordena os índices do melhor para o pior e copia os `elite` primeiros.
  const order = fit.map((_, i) => i).sort((a, b) => fit[b]! - fit[a]!);
  const next: Float64Array[] = order.slice(0, cfg.elite).map((i) => Float64Array.from(pop[i]!));

  while (next.length < pop.length) {
    // 1. Escolhe o pai A por torneio e começa o filho como uma cópia dele.
    const a = pop[tournamentPick(fit, cfg.tournament, rng)]!;
    const child = Float64Array.from(a);
    // 2. Cruzamento: cada peso tem 50% de chance de vir do pai B.
    if (cfg.crossover) {
      const b = pop[tournamentPick(fit, cfg.tournament, rng)]!;
      for (let k = 0; k < child.length; k++) if (rng() < 0.5) child[k] = b[k]!;
    }
    // 3. Mutação: cada peso, com probabilidade mutationRate, recebe um ruído normal.
    for (let k = 0; k < child.length; k++) {
      if (rng() < cfg.mutationRate) child[k]! += cfg.mutationStd * gaussian(rng);
    }
    next.push(child);
  }
  return next;
}

// Estatísticas de uma geração, para imprimir o progresso.
export interface GenStats {
  gen: number;
  best: number; // melhor aptidão média desta geração (nas sementes DESTA geração)
  mean: number; // aptidão média da população inteira
  bestScore: number; // média de canos passados pelo melhor indivíduo
  bestSolved: boolean; // o melhor indivíduo chegou a maxFrames em todas as partidas
  framesUsed: number; // total acumulado de frames simulados: o "custo em amostras"
}

export interface EvolveResult {
  champion: Float64Array; // a melhor rede da última geração avaliada
  history: GenStats[];
  solvedAtGen: number | null; // primeira geração em que o campeão resolveu tudo (null = nunca)
  framesUsed: number;
}

export interface EvolveOptions {
  net: MLP; // a arquitetura (formato) da rede; os pesos ficam na população
  obs: Observer; // o que a rede enxerga
  ga?: Partial<GAConfig>; // sobrescreve parte de DEFAULT_GA
  game?: GameConfig;
  seed?: number;
  stopWhenSolved?: number; // para depois que o campeão resolver tantas gerações seguidas
  onGen?: (s: GenStats) => void; // chamado ao fim de cada geração (para imprimir)
}

// Roda o algoritmo genético completo e devolve o campeão.
export function evolve(opts: EvolveOptions): EvolveResult {
  const cfg = { ...DEFAULT_GA, ...opts.ga };
  const game = opts.game ?? DEFAULT_GAME;
  const rng = mulberry32(opts.seed ?? 1);
  const stopAfter = opts.stopWhenSolved ?? 3;

  // Geração 0: redes com pesos totalmente aleatórios.
  let pop = Array.from({ length: cfg.popSize }, () => opts.net.init(rng));
  const fixedSeeds = Array.from({ length: cfg.episodes }, () => randInt(rng));
  const history: GenStats[] = [];
  let framesUsed = 0;
  let solvedStreak = 0;
  let solvedAtGen: number | null = null;
  let champion = pop[0]!;

  for (let gen = 0; gen < cfg.generations; gen++) {
    // Percursos desta geração. Todos os indivíduos jogam os MESMOS percursos.
    const seeds = cfg.seedMode === 'fixed' ? fixedSeeds : Array.from({ length: cfg.episodes }, () => randInt(rng));

    // Todo indivíduo é reavaliado a cada geração, inclusive a elite.
    // Se a elite mantivesse a aptidão antiga, uma única partida de sorte
    // deixaria uma rede mediana no topo para sempre (a aptidão é ruidosa
    // quando os percursos mudam).
    const results = pop.map((params) => seeds.map((s) => runEpisode(netPolicy(opts.net, params, opts.obs), s, game)));
    const fit = results.map((rs) => rs.reduce((a, r) => a + fitnessOf(r, cfg.fitness), 0) / rs.length);
    for (const rs of results) for (const r of rs) framesUsed += r.frames;

    // Encontra o melhor da geração.
    let bi = 0;
    for (let i = 1; i < fit.length; i++) if (fit[i]! > fit[bi]!) bi = i;
    champion = pop[bi]!;
    const bestSolved = results[bi]!.every((r) => r.truncated);

    const stats: GenStats = {
      gen,
      best: fit[bi]!,
      mean: fit.reduce((a, b) => a + b, 0) / fit.length,
      bestScore: results[bi]!.reduce((a, r) => a + r.score, 0) / seeds.length,
      bestSolved,
      framesUsed,
    };
    history.push(stats);
    opts.onGen?.(stats);

    // Critério de parada: o campeão resolveu `stopAfter` gerações seguidas.
    solvedStreak = bestSolved ? solvedStreak + 1 : 0;
    if (bestSolved && solvedAtGen === null) solvedAtGen = gen;
    if (solvedStreak >= stopAfter) break;

    pop = nextGeneration(pop, fit, cfg, rng);
  }

  return { champion: Float64Array.from(champion), history, solvedAtGen, framesUsed };
}
