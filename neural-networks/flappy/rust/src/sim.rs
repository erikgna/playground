// =============================================================================
// sim.rs — Jogar partidas e avaliar políticas (port de src/sim.ts).
//
// Uma POLÍTICA é qualquer coisa que olhe o jogo e decida bater as asas ou não.
// Em Rust isso vira o trait `FnMut(&Game) -> bool`: closures que podem ter
// estado próprio (como o gerador de randomFlap). As funções abaixo são
// genéricas sobre a política, então o compilador gera uma versão especializada
// (e embutida) para cada uma: sem chamada dinâmica no laço do jogo.
// =============================================================================

use crate::cli::to_fixed;
use crate::features::Observer;
use crate::game::{Game, GameConfig};
use crate::nn::{Mlp, MAX_WIDTH};

#[derive(Clone, Copy, Debug)]
pub struct EpisodeResult {
    pub frames: u32,
    pub score: u32,
    pub truncated: bool,
    pub gap_dist: f64, // |pássaro - centro do vão| / altura, no momento da morte
}

pub fn run_episode<P: FnMut(&Game) -> bool>(policy: &mut P, seed: u32, cfg: &GameConfig) -> EpisodeResult {
    let mut g = Game::new(*cfg, seed);
    while g.alive {
        let flap = policy(&g);
        g.step(flap);
    }
    let (p1, _) = g.upcoming();
    EpisodeResult { frames: g.frame, score: g.score, truncated: g.truncated, gap_dist: (g.y - p1.gap_y).abs() / cfg.height }
}

// Rede + parâmetros + observador -> política (bate as asas se logit > 0).
pub fn net_policy<'a>(net: &'a Mlp, params: &'a [f64], obs: &'a Observer) -> impl FnMut(&Game) -> bool + 'a {
    let mut buf = [0.0f64; MAX_WIDTH];
    move |g| {
        obs.observe(g, &mut buf);
        net.predict(params, &buf[..obs.size]) > 0.0
    }
}

// Sementes reservadas (o treino nunca as usa). Ver sim.ts.
pub fn test_seeds() -> Vec<u32> {
    (0..30).map(|i| 900_000_000 + i).collect()
}
pub fn validation_seeds() -> Vec<u32> {
    (0..30).map(|i| 700_000_000 + i).collect()
}

#[derive(Clone, Copy, Debug)]
pub struct EvalSummary {
    pub mean_score: f64,
    pub median_score: u32,
    pub min_score: u32,
    pub solved_frac: f64,
}

pub fn evaluate<P: FnMut(&Game) -> bool>(policy: &mut P, seeds: &[u32], cfg: &GameConfig) -> EvalSummary {
    let rs: Vec<EpisodeResult> = seeds.iter().map(|&s| run_episode(policy, s, cfg)).collect();
    let mut scores: Vec<u32> = rs.iter().map(|r| r.score).collect();
    scores.sort_unstable();
    EvalSummary {
        mean_score: scores.iter().map(|&s| s as f64).sum::<f64>() / scores.len() as f64,
        median_score: scores[scores.len() / 2],
        min_score: scores[0],
        solved_frac: rs.iter().filter(|r| r.truncated).count() as f64 / rs.len() as f64,
    }
}

pub fn fmt_eval(e: &EvalSummary) -> String {
    format!(
        "mean {:>6}  median {:>4}  min {:>4}  solved {:>3}%",
        to_fixed(e.mean_score, 1),
        e.median_score,
        e.min_score,
        to_fixed(e.solved_frac * 100.0, 0)
    )
}

// Mediana (o valor do meio depois de ordenar; para n par, o de cima, como em TS).
pub fn median(xs: &[f64]) -> f64 {
    let mut s = xs.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap());
    s[s.len() / 2]
}
