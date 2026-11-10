// =============================================================================
// harness.rs — Treina N vezes com sementes diferentes, avalia cada campeão no
// conjunto de teste e devolve MEDIANAS (port de src/experiments/harness.ts).
// =============================================================================

use flappy_nn::cli::to_fixed;
use flappy_nn::features::Observer;
use flappy_nn::game::{GameConfig, DEFAULT_GAME};
use flappy_nn::neuroevolution::{evolve, EvolveOptions, GaConfig};
use flappy_nn::nn::Mlp;
use flappy_nn::sim::{evaluate, median, net_policy, test_seeds};

pub struct RunSpec<'a> {
    pub hidden: Vec<usize>,
    pub obs: &'a Observer,
    pub ga: GaConfig, // `generations` é sobrescrito por `gens`
    pub train_game: GameConfig,
    pub test_games: Vec<GameConfig>,
    pub test_obs: Option<&'a Observer>,
    pub runs: usize,
    pub gens: usize,
}

impl<'a> RunSpec<'a> {
    pub fn new(obs: &'a Observer, runs: usize, gens: usize) -> Self {
        RunSpec { hidden: vec![6], obs, ga: GaConfig::default(), train_game: DEFAULT_GAME, test_games: vec![DEFAULT_GAME], test_obs: None, runs, gens }
    }
}

pub struct RunSummary {
    pub solved: usize,
    pub med_gens: f64,
    pub med_frames: f64,
    pub test_solved: Vec<f64>, // uma mediana por jogo de teste
    pub test_mean: Vec<f64>,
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

// Atalho: igual ao jogo padrão, exceto pelos campos alterados pela closure.
pub fn game_with(f: impl FnOnce(&mut GameConfig)) -> GameConfig {
    let mut g = DEFAULT_GAME;
    f(&mut g);
    g
}
