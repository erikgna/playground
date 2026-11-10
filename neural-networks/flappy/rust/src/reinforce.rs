// =============================================================================
// reinforce.rs — Abordagem 2: gradiente de política, REINFORCE (port de src/reinforce.ts).
//
//   π(bater | s) = sigmoid(logit(s))
//   ∇J ≈ Σ_t ∇ log π(a_t | s_t) · Â_t,   com  d log π(a)/dz = a - p
//
// A derivação e as armadilhas (exploração, atribuição de crédito, viés inicial)
// estão explicadas em reinforce.ts.
// =============================================================================

use crate::features::Observer;
use crate::game::{Game, GameConfig, DEFAULT_GAME};
use crate::nn::{sigmoid, Mlp, MAX_WIDTH};
use crate::rng::Rng;

#[derive(Clone, Copy, Debug)]
pub struct PgConfig {
    pub lr: f64,
    pub gamma: f64, // desconto por DECISÃO, não por frame
    pub batch_episodes: usize,
    pub updates: usize,
    pub action_repeat: u32,
    pub init_bias: f64, // p(bater) inicial = sigmoid(init_bias)
    pub death_penalty: f64,
}

impl Default for PgConfig {
    fn default() -> Self {
        PgConfig { lr: 0.01, gamma: 0.97, batch_episodes: 16, updates: 600, action_repeat: 3, init_bias: -2.0, death_penalty: -1.0 }
    }
}

// Adam: subida de gradiente com momento (m) e escala por parâmetro (v).
pub struct Adam {
    m: Vec<f64>,
    v: Vec<f64>,
    t: i32,
    b1: f64,
    b2: f64,
    eps: f64,
}

impl Adam {
    pub fn new(n: usize) -> Self {
        Adam { m: vec![0.0; n], v: vec![0.0; n], t: 0, b1: 0.9, b2: 0.999, eps: 1e-8 }
    }

    pub fn step(&mut self, params: &mut [f64], grad: &[f64], lr: f64) {
        self.t += 1;
        let c1 = 1.0 - self.b1.powf(self.t as f64);
        let c2 = 1.0 - self.b2.powf(self.t as f64);
        for k in 0..params.len() {
            let g = grad[k];
            self.m[k] = self.b1 * self.m[k] + (1.0 - self.b1) * g;
            self.v[k] = self.b2 * self.v[k] + (1.0 - self.b2) * g * g;
            params[k] += (lr * (self.m[k] / c1)) / ((self.v[k] / c2).sqrt() + self.eps);
        }
    }
}

struct Step {
    acts: Vec<Vec<f64>>, // ativações (para o backward)
    action: u8,          // 1 = bateu as asas
    p: f64,
    reward: f64,
}

struct Episode {
    steps: Vec<Step>,
    frames: u32,
    score: u32,
}

fn play_stochastic(net: &Mlp, params: &[f64], obs: &Observer, seed: u32, cfg: &PgConfig, game: &GameConfig, rng: &mut Rng) -> Episode {
    let mut g = Game::new(*game, seed);
    let mut steps = Vec::new();
    let mut buf = [0.0f64; MAX_WIDTH];
    while g.alive {
        obs.observe(&g, &mut buf);
        let acts = net.forward(params, &buf[..obs.size]);
        let p = sigmoid(acts[acts.len() - 1][0]);
        let action: u8 = if rng.next_f64() < p { 1 } else { 0 };
        // Bate só no 1º frame da repetição; depois deixa rolar k-1 frames.
        let mut reward = 0.0;
        let mut k = 0;
        while k < cfg.action_repeat && g.alive {
            g.step(k == 0 && action == 1);
            reward += if g.alive || g.truncated { 0.1 } else { cfg.death_penalty };
            k += 1;
        }
        steps.push(Step { acts, action, p, reward });
    }
    Episode { steps, frames: g.frame, score: g.score }
}

#[derive(Clone, Copy, Debug)]
pub struct PgStats {
    pub update: usize,
    pub mean_score: f64,
    pub mean_p: f64,
    pub frames_used: u64,
}

pub struct PgResult {
    pub params: Vec<f64>,
    pub history: Vec<PgStats>,
    pub frames_used: u64,
}

pub fn train_reinforce(net: &Mlp, obs: &Observer, cfg: &PgConfig, seed: u32, mut on_update: impl FnMut(&PgStats, &[f64])) -> PgResult {
    let game = DEFAULT_GAME;
    let mut rng = Rng::new(seed);
    let mut params = net.init(&mut rng, cfg.init_bias);
    let mut adam = Adam::new(params.len());
    let mut history = Vec::new();
    let mut frames_used: u64 = 0;

    for u in 0..cfg.updates {
        // 1. Um lote de partidas com a política atual (semente e sorteios vêm do mesmo rng, na mesma ordem do TS).
        let mut episodes = Vec::with_capacity(cfg.batch_episodes);
        for _ in 0..cfg.batch_episodes {
            let s = rng.rand_int();
            episodes.push(play_stochastic(net, &params, obs, s, cfg, &game, &mut rng));
        }

        // 2. Retorno descontado G_t = r_t + γ G_{t+1}, de trás para frente.
        let mut all: Vec<(&Step, f64)> = Vec::new();
        for ep in &episodes {
            frames_used += ep.frames as u64;
            let mut rets = vec![0.0; ep.steps.len()];
            let mut g_acc = 0.0;
            for t in (0..ep.steps.len()).rev() {
                g_acc = ep.steps[t].reward + cfg.gamma * g_acc;
                rets[t] = g_acc;
            }
            all.extend(ep.steps.iter().zip(rets));
        }

        // 3. Normaliza os retornos no lote (linha de base + escala).
        let n = all.len() as f64;
        let mean = all.iter().map(|x| x.1).sum::<f64>() / n;
        let var = all.iter().map(|x| (x.1 - mean).powi(2)).sum::<f64>() / n;
        let std = if var.sqrt() == 0.0 || var.sqrt().is_nan() { 1.0 } else { var.sqrt() };

        // 4. Gradiente: (a - p) × vantagem, retropropagado.
        let mut grad = vec![0.0; params.len()];
        for (s, g_ret) in &all {
            let adv = (g_ret - mean) / std;
            net.backward(&params, &s.acts, &[(s.action as f64 - s.p) * adv], &mut grad);
        }
        for g in grad.iter_mut() {
            *g /= n;
        }

        // 5. Ajusta os pesos.
        adam.step(&mut params, &grad, cfg.lr);

        let stats = PgStats {
            update: u,
            mean_score: episodes.iter().map(|e| e.score as f64).sum::<f64>() / episodes.len() as f64,
            mean_p: all.iter().map(|x| x.0.p).sum::<f64>() / n,
            frames_used,
        };
        history.push(stats);
        on_update(&stats, &params);
    }
    PgResult { params, history, frames_used }
}
