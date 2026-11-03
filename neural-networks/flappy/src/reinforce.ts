// =============================================================================
// reinforce.ts — Abordagem 2: gradiente de política (REINFORCE, Williams 1992).
//
// A MESMA rede, mas um sinal de aprendizado completamente diferente.
//
// No algoritmo genético havia uma POPULAÇÃO, e o aprendizado era "fique com os
// genomas que foram bem". Aqui existe UMA única rede, e ela é ajustada aos
// pouquinhos: a cada rodada, empurramos TODOS os pesos na direção que torna as
// boas ações mais prováveis e as más ações menos prováveis.
//
// ----------------------------------------------------------------------------
// A IDEIA SEM FÓRMULAS
// ----------------------------------------------------------------------------
// 1. A rede não decide "bate" ou "não bate" de forma fixa. Ela dá uma
//    PROBABILIDADE p de bater as asas, e nós SORTEAMOS a ação com essa
//    probabilidade. Isso é EXPLORAÇÃO: às vezes a rede tenta algo diferente
//    do habitual, e só assim descobre se havia algo melhor.
// 2. Jogamos várias partidas e anotamos, para cada decisão, o que aconteceu
//    DEPOIS dela (a "recompensa futura", ou retorno).
// 3. Decisões seguidas de um resultado melhor que o normal ficam mais
//    prováveis; decisões seguidas de um resultado pior ficam menos prováveis.
// 4. Repetimos centenas de vezes.
//
// ----------------------------------------------------------------------------
// A MATEMÁTICA
// ----------------------------------------------------------------------------
//   π(bater | s) = sigmoid(logit(s))            (π = "a política", s = estado)
//   ∇J ≈ Σ_t  ∇ log π(a_t | s_t) · Â_t           (Â = retorno normalizado, a "vantagem")
//
// Lê-se: "o gradiente do desempenho J é a soma, sobre todas as decisões, da
// direção que torna aquela decisão mais provável, vezes o quão boa ela foi".
//
// Para uma política de Bernoulli (duas ações) com p = sigmoid(z):
//   d log π(a) / dz = a - p           (a ∈ {0, 1})
// Esse único número é o dOut que entregamos para MLP.backward(). Todo o resto é
// a regra da cadeia que já está dentro de backward().
//
// Partes difíceis que este método expõe (ver experimento 06):
//   - Exploração: as ações precisam ser SORTEADAS, senão não há o que comparar.
//   - Atribuição de crédito: o frame que condenou o pássaro fica ~30 frames
//     antes da batida. Qual decisão foi a culpada? O desconto γ e a taxa de
//     decisão (actionRepeat) controlam isso.
//   - Inicialização: p(bater) = 0,5 a 60 fps leva o pássaro direto para o teto.
// =============================================================================

import { DEFAULT_GAME, Game, type GameConfig } from './game.js';
import type { Observer } from './features.js';
import { sigmoid, type MLP } from './nn.js';
import { mulberry32, randInt, type Rng } from './rng.js';

export interface PGConfig {
  lr: number; // taxa de aprendizado (learning rate): o tamanho de cada passo de ajuste
  gamma: number; // desconto γ por DECISÃO (não por frame). Ver o comentário em trainReinforce.
  batchEpisodes: number; // partidas jogadas antes de cada ajuste dos pesos
  updates: number; // quantos ajustes fazer no total
  actionRepeat: number; // mantém cada decisão por k frames (também chamado de "frame skip")
  initBias: number; // viés inicial da saída -> p(bater) inicial = sigmoid(initBias)
  deathPenalty: number; // recompensa (negativa) recebida ao morrer
}

export const DEFAULT_PG: PGConfig = {
  lr: 0.01,
  gamma: 0.97,
  batchEpisodes: 16,
  updates: 600,
  actionRepeat: 3,
  initBias: -2, // sigmoid(-2) ≈ 0,12: começa batendo as asas pouco, para não morrer no teto
  deathPenalty: -1,
};

// Adam (Kingma & Ba, 2014): o otimizador, ou seja, a regra que usa o gradiente
// para mudar os pesos.
//
// O jeito mais simples (SGD, descida de gradiente) seria: peso += lr * gradiente.
// O Adam melhora isso de duas formas:
//   - m (momento): uma média móvel do gradiente. Suaviza o ruído e mantém a
//     direção, como uma bola descendo uma ladeira que ganha embalo.
//   - v: uma média móvel do gradiente AO QUADRADO. Divide o passo por √v, então
//     cada peso ganha um passo de tamanho parecido, seja o gradiente dele
//     enorme ou minúsculo.
// O SGD simples também funciona, mas exige muito mais ajuste fino: a escala do
// gradiente muda em ordens de grandeza conforme as partidas ficam mais longas.
export class Adam {
  private m: Float64Array;
  private v: Float64Array;
  private t = 0; // contador de passos (usado na correção de viés abaixo)
  constructor(
    n: number,
    private readonly b1 = 0.9, // memória da média do gradiente
    private readonly b2 = 0.999, // memória da média do gradiente²
    private readonly eps = 1e-8, // evita divisão por zero
  ) {
    this.m = new Float64Array(n);
    this.v = new Float64Array(n);
  }
  // SUBIDA de gradiente (ascent): params += lr * m̂ / (√v̂ + ε).
  // É "+=" porque queremos AUMENTAR a recompensa (em vez de diminuir um erro).
  step(params: Float64Array, grad: Float64Array, lr: number): void {
    this.t++;
    // c1 e c2 corrigem o fato de m e v começarem em zero (senão os primeiros
    // passos seriam pequenos demais).
    const c1 = 1 - this.b1 ** this.t;
    const c2 = 1 - this.b2 ** this.t;
    for (let k = 0; k < params.length; k++) {
      const g = grad[k]!;
      this.m[k] = this.b1 * this.m[k]! + (1 - this.b1) * g;
      this.v[k] = this.b2 * this.v[k]! + (1 - this.b2) * g * g;
      params[k]! += (lr * (this.m[k]! / c1)) / (Math.sqrt(this.v[k]! / c2) + this.eps);
    }
  }
}

// Uma decisão registrada durante uma partida.
interface Step {
  acts: Float64Array[]; // ativações da rede (necessárias para o backward depois)
  action: 0 | 1; // o que foi sorteado: 1 = bateu as asas
  p: number; // a probabilidade de bater que a rede deu
  reward: number; // recompensa recebida até a próxima decisão
}

// Joga uma partida SORTEANDO as ações (política estocástica) e registra cada decisão.
function playStochastic(net: MLP, params: Float64Array, obs: Observer, seed: number, cfg: PGConfig, game: GameConfig, rng: Rng) {
  const g = new Game(game, seed);
  const steps: Step[] = [];
  while (g.alive) {
    const acts = net.forward(params, obs.observe(g));
    const p = sigmoid(acts[acts.length - 1]![0]!);
    const action: 0 | 1 = rng() < p ? 1 : 0; // sorteio: bate com probabilidade p
    // A batida de asas só acontece no primeiro frame da repetição. Manter
    // "bater" por k frames só redefiniria vy k vezes, o que dá no mesmo que
    // uma única batida no final. Então repetir = "decidir e depois deixar
    // rolar por k-1 frames".
    //
    // Recompensa: +0,1 por frame vivo, e deathPenalty no frame da morte.
    let reward = 0;
    for (let k = 0; k < cfg.actionRepeat && g.alive; k++) {
      g.step(k === 0 && action === 1);
      reward += g.alive || g.truncated ? 0.1 : cfg.deathPenalty;
    }
    steps.push({ acts, action, p, reward });
  }
  return { steps, frames: g.frame, score: g.score, truncated: g.truncated };
}

export interface PGStats {
  update: number;
  meanScore: number; // política estocástica (com sorteio), nas partidas de treino
  meanP: number; // probabilidade média de bater as asas. Fique de olho se ela despencar para 0 ou 1.
  framesUsed: number;
}

// Treina a rede com REINFORCE e devolve os parâmetros finais.
export function trainReinforce(opts: {
  net: MLP;
  obs: Observer;
  pg?: Partial<PGConfig>;
  game?: GameConfig;
  seed?: number;
  onUpdate?: (s: PGStats, params: Float64Array) => void;
}): { params: Float64Array; history: PGStats[]; framesUsed: number } {
  const cfg = { ...DEFAULT_PG, ...opts.pg };
  const game = opts.game ?? DEFAULT_GAME;
  const rng = mulberry32(opts.seed ?? 1);
  const params = opts.net.init(rng, cfg.initBias);
  const adam = new Adam(params.length);
  const history: PGStats[] = [];
  let framesUsed = 0;

  for (let u = 0; u < cfg.updates; u++) {
    // 1. Joga um lote de partidas com a política atual.
    const episodes = Array.from({ length: cfg.batchEpisodes }, () =>
      playStochastic(opts.net, params, opts.obs, randInt(rng), cfg, game, rng),
    );

    // 2. Retorno descontado para cada decisão: G_t = r_t + γ G_{t+1}
    //    Em português: "a recompensa agora + γ × tudo o que veio depois".
    //    Com γ = 0,97, uma recompensa 10 decisões à frente vale 0,97^10 ≈ 74%
    //    de uma recompensa imediata. Isso faz cada decisão ser "culpada"
    //    principalmente pelo que aconteceu logo depois dela. Calculamos de
    //    trás para frente porque cada G depende do G seguinte.
    const all: { s: Step; G: number }[] = [];
    for (const ep of episodes) {
      framesUsed += ep.frames;
      let G = 0;
      const rets = new Array<number>(ep.steps.length);
      for (let t = ep.steps.length - 1; t >= 0; t--) rets[t] = G = ep.steps[t]!.reward + cfg.gamma * G;
      ep.steps.forEach((s, t) => all.push({ s, G: rets[t]! }));
    }

    // 3. Linha de base + escala: normaliza os retornos sobre o lote (subtrai a
    //    média e divide pelo desvio padrão). Subtrair a média é o que faz
    //    "melhor que o normal" empurrar para cima e "pior que o normal"
    //    empurrar para baixo. Sem isso, toda ação com retorno positivo seria
    //    reforçada, inclusive as ruins.
    const mean = all.reduce((a, x) => a + x.G, 0) / all.length;
    const std = Math.sqrt(all.reduce((a, x) => a + (x.G - mean) ** 2, 0) / all.length) || 1;

    // 4. Gradiente: para cada decisão, (a - p) × vantagem, retropropagado pela rede.
    //    Se a ação foi "bater" (a=1) e a vantagem é positiva, (1 - p) > 0
    //    empurra p para cima. Se a vantagem é negativa, empurra para baixo.
    const grad = new Float64Array(params.length);
    for (const { s, G } of all) {
      const adv = (G - mean) / std;
      opts.net.backward(params, s.acts, [(s.action - s.p) * adv], grad);
    }
    for (let k = 0; k < grad.length; k++) grad[k]! /= all.length; // média sobre o lote

    // 5. Ajusta os pesos.
    adam.step(params, grad, cfg.lr);

    const stats: PGStats = {
      update: u,
      meanScore: episodes.reduce((a, e) => a + e.score, 0) / episodes.length,
      meanP: all.reduce((a, x) => a + x.s.p, 0) / all.length,
      framesUsed,
    };
    history.push(stats);
    opts.onUpdate?.(stats, params);
  }
  return { params, history, framesUsed };
}
