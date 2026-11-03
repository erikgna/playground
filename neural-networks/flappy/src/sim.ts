// =============================================================================
// sim.ts — Jogar partidas e avaliar políticas.
//
// POLÍTICA (policy): qualquer coisa que olhe o estado do jogo e decida "bater
// as asas" ou "não bater". Pode ser uma rede neural, uma regra escrita à mão
// ou um cara ou coroa. O termo vem do aprendizado por reforço: a política é a
// "estratégia" do jogador.
//
// Manter isso abstrato deixa as referências (regras fixas) e as redes
// treinadas passarem exatamente pela mesma avaliação. Assim a comparação é justa.
//
// EPISÓDIO: uma partida completa, do início até o pássaro morrer (ou chegar ao
// limite de frames).
// =============================================================================

import { DEFAULT_GAME, Game, type GameConfig } from './game.js';
import type { Observer } from './features.js';
import type { MLP } from './nn.js';

// Uma política é uma função: estado do jogo -> true (bater as asas) ou false.
export type Policy = (g: Game) => boolean;

export interface EpisodeResult {
  frames: number; // quantos frames sobreviveu
  score: number; // quantos canos passou
  truncated: boolean; // sobreviveu até maxFrames (= "resolveu" esta partida)
  gapDist: number; // |pássaro - centro do vão| / altura, no momento da morte. Usado em neuroevolution.ts.
}

// Joga uma partida inteira com a política dada e devolve o resultado.
export function runEpisode(policy: Policy, seed: number, cfg: GameConfig = DEFAULT_GAME): EpisodeResult {
  const g = new Game(cfg, seed);
  while (g.alive) g.step(policy(g)); // o loop do jogo inteiro: perguntar à política, avançar um frame
  const [p1] = g.upcoming();
  return { frames: g.frame, score: g.score, truncated: g.truncated, gapDist: Math.abs(g.y - p1.gapY) / cfg.height };
}

// Transforma uma rede neural + seus parâmetros + o que ela enxerga em uma
// política: observa o jogo, passa pela rede, bate as asas se a saída for > 0.
export function netPolicy(net: MLP, params: Float64Array, obs: Observer): Policy {
  return (g) => net.predict(params, obs.observe(g)) > 0;
}

// Sementes de TESTE ("held-out", reservadas). O treino NUNCA usa estas:
// as sementes de treino vêm do gerador aleatório de cada execução e são
// menores que 2^31, enquanto estas são fixas e documentadas. Todo número de
// "teste" no README vem daqui.
//
// POR QUE ISSO É IMPORTANTE: uma rede pode "decorar" os percursos em que
// treinou. Medir o desempenho em percursos que ela nunca viu é a única forma
// honesta de saber se ela realmente aprendeu a jogar. Isso se chama avaliar a
// GENERALIZAÇÃO.
export const TEST_SEEDS = Array.from({ length: 30 }, (_, i) => 900_000_000 + i);

// Sementes de VALIDAÇÃO: um segundo conjunto reservado, usado pelo visualizador
// para ESCOLHER qual rede guardar como campeã. Por que não usar as de teste
// para isso? Se escolhermos a rede que foi melhor no teste, o número de teste
// dela fica otimista (é a "maldição do vencedor" de novo: escolhemos justamente
// a que teve sorte naqueles 30 percursos). Então: validação para escolher,
// teste só para medir a escolhida.
export const VALIDATION_SEEDS = Array.from({ length: 30 }, (_, i) => 700_000_000 + i);

export interface EvalSummary {
  meanScore: number; // média de canos passados
  medianScore: number; // mediana (o valor do meio; menos afetada por casos extremos que a média)
  minScore: number; // pior partida
  solvedFrac: number; // fração das partidas que chegaram a maxFrames
}

// Joga uma partida em cada semente de teste e resume os resultados.
export function evaluate(policy: Policy, seeds = TEST_SEEDS, cfg: GameConfig = DEFAULT_GAME): EvalSummary {
  const rs = seeds.map((s) => runEpisode(policy, s, cfg));
  const scores = rs.map((r) => r.score).sort((a, b) => a - b);
  return {
    meanScore: scores.reduce((a, b) => a + b, 0) / scores.length,
    medianScore: scores[Math.floor(scores.length / 2)]!,
    minScore: scores[0]!,
    solvedFrac: rs.filter((r) => r.truncated).length / rs.length,
  };
}

// Formata um EvalSummary em uma linha de texto para o terminal.
export function fmtEval(e: EvalSummary): string {
  return `mean ${e.meanScore.toFixed(1).padStart(6)}  median ${String(e.medianScore).padStart(4)}  min ${String(e.minScore).padStart(4)}  solved ${(e.solvedFrac * 100).toFixed(0).padStart(3)}%`;
}

// Mediana de uma lista de números (o valor do meio depois de ordenar).
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}
