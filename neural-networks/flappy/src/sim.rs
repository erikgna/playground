// =============================================================================
// sim.rs — Jogar partidas e dar notas.
//
// Uma POLÍTICA é qualquer jogador: recebe o jogo e responde "bater as asas?"
// (true/false). Pode ser a rede, uma regra escrita à mão ou um sorteio.
// Todos passam pela mesma avaliação, então as notas são comparáveis.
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
    pub gap_dist: f64, // quão longe do centro do vão o pássaro morreu (0 = bem no centro)
}

// Joga uma partida inteira, do início até morrer (ou vencer).
pub fn run_episode<P: FnMut(&Game) -> bool>(policy: &mut P, seed: u32, cfg: &GameConfig) -> EpisodeResult {
    let mut g = Game::new(*cfg, seed);
    while g.alive {
        let flap = policy(&g);
        g.step(flap);
    }
    let (p1, _) = g.upcoming();
    EpisodeResult { frames: g.frame, score: g.score, truncated: g.truncated, gap_dist: (g.y - p1.gap_y).abs() / cfg.height }
}

// Transforma uma rede num jogador: bate as asas se a saída da rede for > 0.
pub fn net_policy<'a>(net: &'a Mlp, params: &'a [f64], obs: &'a Observer) -> impl FnMut(&Game) -> bool + 'a {
    let mut buf = [0.0f64; MAX_WIDTH];
    move |g| {
        obs.observe(g, &mut buf);
        net.predict(params, &buf[..obs.size]) > 0.0
    }
}

// Os 30 percursos de TESTE. O treino nunca usa estes, então medem se a rede
// aprendeu a jogar ou só decorou.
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

// Joga um percurso por semente e resume: média, mediana, pior e % vencidos.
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

// Mediana: o valor do meio depois de ordenar (com quantidade par, o de cima).
pub fn median(xs: &[f64]) -> f64 {
    let mut s = xs.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap());
    s[s.len() / 2]
}
