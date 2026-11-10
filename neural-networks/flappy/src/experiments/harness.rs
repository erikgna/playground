// =============================================================================
// harness.rs — Ajudante: treina a mesma configuração várias vezes.
//
// Uma execução sozinha engana (pode ter dado sorte ou azar). Então treinamos
// N vezes, testamos cada resultado e devolvemos a MEDIANA.
// =============================================================================

use flappy_nn::cli::to_fixed;
use flappy_nn::features::Observer;
use flappy_nn::game::{GameConfig, DEFAULT_GAME};
use flappy_nn::neuroevolution::{evolve, EvolveOptions, GaConfig};
use flappy_nn::nn::Mlp;
use flappy_nn::sim::{evaluate, median, net_policy, test_seeds};

// O que treinar e como testar.
pub struct RunSpec<'a> {
    pub hidden: Vec<usize>,          // neurônios no meio, ex.: [6]
    pub obs: &'a Observer,           // o que a rede enxerga
    pub ga: GaConfig,                // ajustes da evolução (`generations` é trocado por `gens`)
    pub train_game: GameConfig,      // jogo usado no treino
    pub test_games: Vec<GameConfig>, // jogos usados no teste
    pub test_obs: Option<&'a Observer>,
    pub runs: usize,                 // quantas vezes treinar
    pub gens: usize,                 // máximo de gerações por treino
}

impl<'a> RunSpec<'a> {
    pub fn new(obs: &'a Observer, runs: usize, gens: usize) -> Self {
        RunSpec { hidden: vec![6], obs, ga: GaConfig::default(), train_game: DEFAULT_GAME, test_games: vec![DEFAULT_GAME], test_obs: None, runs, gens }
    }
}

pub struct RunSummary {
    pub solved: usize,         // quantos treinos venceram os percursos de treino
    pub med_gens: f64,         // mediana de gerações até vencer
    pub med_frames: f64,       // mediana do custo (frames jogados)
    pub test_solved: Vec<f64>, // mediana de % vencida no teste, uma por jogo de teste
    pub test_mean: Vec<f64>,   // mediana da média de canos no teste
}

pub fn run_many(s: &RunSpec) -> RunSummary {
    let mut sizes = vec![s.obs.size];
    sizes.extend(&s.hidden);
    sizes.push(1);
    let net = Mlp::new(&sizes);
    let seeds = test_seeds();
    let mut gens = Vec::new();
    let mut frames = Vec::new();
    let mut ts: Vec<Vec<f64>> = vec![Vec::new(); s.test_games.len()];
    let mut tm: Vec<Vec<f64>> = vec![Vec::new(); s.test_games.len()];
    let mut solved = 0;
    for run in 0..s.runs {
        let opts = EvolveOptions {
            seed: 1000 + run as u32,
            game: s.train_game,
            ga: GaConfig { generations: s.gens, ..s.ga },
            ..EvolveOptions::new(&net, s.obs)
        };
        let r = evolve(&opts, |_| {});
        if r.solved_at_gen.is_some() {
            solved += 1;
        }
        gens.push(r.solved_at_gen.unwrap_or(s.gens) as f64);
        frames.push(r.frames_used as f64);
        for (i, g) in s.test_games.iter().enumerate() {
            let e = evaluate(&mut net_policy(&net, &r.champion, s.test_obs.unwrap_or(s.obs)), &seeds, g);
            ts[i].push(e.solved_frac);
            tm[i].push(e.mean_score);
        }
    }
    RunSummary {
        solved,
        med_gens: median(&gens),
        med_frames: median(&frames),
        test_solved: ts.iter().map(|v| median(v)).collect(),
        test_mean: tm.iter().map(|v| median(v)).collect(),
    }
}

pub fn pct(x: f64) -> String {
    format!("{}%", to_fixed(x * 100.0, 0))
}

// Atalho para criar uma variação do jogo: game_with(|g| g.gravity = 0.8).
pub fn game_with(f: impl FnOnce(&mut GameConfig)) -> GameConfig {
    let mut g = DEFAULT_GAME;
    f(&mut g);
    g
}
