// =============================================================================
// neuroevolution.rs — Abordagem 1: algoritmo genético sobre os pesos
// (port de src/neuroevolution.ts).
//
// Mesmo laço (elitismo -> torneio -> cruzamento -> mutação), mesma ordem de
// consumo do gerador aleatório, então a mesma semente produz a mesma evolução.
// Vocabulário e motivação estão em neuroevolution.ts.
// =============================================================================

use crate::features::Observer;
use crate::game::{GameConfig, DEFAULT_GAME};
use crate::nn::Mlp;
use crate::rng::Rng;
use crate::sim::{net_policy, run_episode, EpisodeResult};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SeedMode {
    Fresh,
    Fixed,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Fitness {
    Frames,
    Shaped,
}

#[derive(Clone, Copy, Debug)]
pub struct GaConfig {
    pub pop_size: usize,
    pub elite: usize,
    pub tournament: usize,
    pub mutation_rate: f64,
    pub mutation_std: f64,
    pub crossover: bool,
    pub episodes: usize,
    pub seed_mode: SeedMode,
    pub fitness: Fitness,
    pub generations: usize,
}

impl Default for GaConfig {
    fn default() -> Self {
        GaConfig {
            pop_size: 50,
            elite: 2,
            tournament: 3,
            mutation_rate: 0.2,
            mutation_std: 0.5,
            crossover: true,
            episodes: 2,
            seed_mode: SeedMode::Fresh,
            fitness: Fitness::Shaped,
            generations: 100,
        }
    }
}

// 'frames': sobreviver mais = melhor. 'shaped': também premia morrer perto do vão.
pub fn fitness_of(r: &EpisodeResult, kind: Fitness) -> f64 {
    match kind {
        Fitness::Frames => r.frames as f64,
        Fitness::Shaped => r.frames as f64 - 200.0 * r.gap_dist,
    }
}

fn pick_index(rng: &mut Rng, n: usize) -> usize {
    (rng.next_f64() * n as f64).floor() as usize
}

fn tournament_pick(fit: &[f64], k: usize, rng: &mut Rng) -> usize {
    let mut best = pick_index(rng, fit.len());
    for _ in 1..k {
        let c = pick_index(rng, fit.len());
        if fit[c] > fit[best] {
            best = c;
        }
    }
    best
}

pub fn next_generation(pop: &[Vec<f64>], fit: &[f64], cfg: &GaConfig, rng: &mut Rng) -> Vec<Vec<f64>> {
    // Ordena do melhor para o pior. sort_by é estável, como o sort do V8:
    // empates mantêm a ordem original, então a elite escolhida é a mesma.
    let mut order: Vec<usize> = (0..fit.len()).collect();
    order.sort_by(|&a, &b| fit[b].partial_cmp(&fit[a]).unwrap());
    let mut next: Vec<Vec<f64>> = order.iter().take(cfg.elite).map(|&i| pop[i].clone()).collect();

    while next.len() < pop.len() {
        let mut child = pop[tournament_pick(fit, cfg.tournament, rng)].clone();
        if cfg.crossover {
            let b = &pop[tournament_pick(fit, cfg.tournament, rng)];
            for k in 0..child.len() {
                if rng.next_f64() < 0.5 {
                    child[k] = b[k];
                }
            }
        }
        for w in child.iter_mut() {
            if rng.next_f64() < cfg.mutation_rate {
                *w += cfg.mutation_std * rng.gaussian();
            }
        }
        next.push(child);
    }
    next
}

#[derive(Clone, Copy, Debug)]
pub struct GenStats {
    pub gen: usize,
    pub best: f64,
    pub mean: f64,
    pub best_score: f64,
    pub best_solved: bool,
    pub frames_used: u64,
}

pub struct EvolveResult {
    pub champion: Vec<f64>,
    pub history: Vec<GenStats>,
    pub solved_at_gen: Option<usize>,
    pub frames_used: u64,
}

pub struct EvolveOptions<'a> {
    pub net: &'a Mlp,
    pub obs: &'a Observer,
    pub ga: GaConfig,
    pub game: GameConfig,
    pub seed: u32,
    pub stop_when_solved: usize,
}

impl<'a> EvolveOptions<'a> {
    pub fn new(net: &'a Mlp, obs: &'a Observer) -> Self {
        EvolveOptions { net, obs, ga: GaConfig::default(), game: DEFAULT_GAME, seed: 1, stop_when_solved: 3 }
    }
}

pub fn evolve(opts: &EvolveOptions, mut on_gen: impl FnMut(&GenStats)) -> EvolveResult {
    let cfg = &opts.ga;
    let mut rng = Rng::new(opts.seed);

    let mut pop: Vec<Vec<f64>> = (0..cfg.pop_size).map(|_| opts.net.init(&mut rng, 0.0)).collect();
    let fixed_seeds: Vec<u32> = (0..cfg.episodes).map(|_| rng.rand_int()).collect();
    let mut history = Vec::new();
    let mut frames_used: u64 = 0;
    let mut solved_streak = 0;
    let mut solved_at_gen = None;
    let mut champion = pop[0].clone();

    for gen in 0..cfg.generations {
        let seeds: Vec<u32> = match cfg.seed_mode {
            SeedMode::Fixed => fixed_seeds.clone(),
            SeedMode::Fresh => (0..cfg.episodes).map(|_| rng.rand_int()).collect(),
        };

        // Todo indivíduo (inclusive a elite) é reavaliado a cada geração.
        let results: Vec<Vec<EpisodeResult>> = pop
            .iter()
            .map(|params| {
                let mut policy = net_policy(opts.net, params, opts.obs);
                seeds.iter().map(|&s| run_episode(&mut policy, s, &opts.game)).collect()
            })
            .collect();
        let fit: Vec<f64> = results
            .iter()
            .map(|rs| rs.iter().map(|r| fitness_of(r, cfg.fitness)).sum::<f64>() / rs.len() as f64)
            .collect();
        frames_used += results.iter().flatten().map(|r| r.frames as u64).sum::<u64>();

        let mut bi = 0;
        for i in 1..fit.len() {
            if fit[i] > fit[bi] {
                bi = i;
            }
        }
        champion = pop[bi].clone();
        let best_solved = results[bi].iter().all(|r| r.truncated);

        let stats = GenStats {
            gen,
            best: fit[bi],
            mean: fit.iter().sum::<f64>() / fit.len() as f64,
            best_score: results[bi].iter().map(|r| r.score as f64).sum::<f64>() / seeds.len() as f64,
            best_solved,
            frames_used,
        };
        history.push(stats);
        on_gen(&stats);

        solved_streak = if best_solved { solved_streak + 1 } else { 0 };
        if best_solved && solved_at_gen.is_none() {
            solved_at_gen = Some(gen);
        }
        if solved_streak >= opts.stop_when_solved {
            break;
        }

        pop = next_generation(&pop, &fit, cfg, &mut rng);
    }

    EvolveResult { champion, history, solved_at_gen, frames_used }
}
