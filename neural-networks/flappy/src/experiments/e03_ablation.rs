// =============================================================================
// 03 — Ablação: muda UM ajuste por vez e mede o efeito.
// Como só uma coisa mudou, a diferença vem dela. Cada linha treina --runs vezes.
//
//   cargo run --release -- ablation
//   cargo run --release -- ablation --only=hidden   # só um grupo
// =============================================================================

use flappy_nn::cli::{arg_num, arg_str, to_fixed};
use flappy_nn::features::{Kind, Observer};
use flappy_nn::neuroevolution::{Fitness, GaConfig, SeedMode};
use flappy_nn::say;

use super::harness::{pct, run_many, RunSpec};

pub fn run() -> i32 {
    let runs = arg_num("runs", 10.0) as usize;
    let gens = arg_num("gens", 150.0) as usize;
    let only = arg_str("only", "");
    let d = GaConfig::default;

    // (grupo, nome, neurônios no meio, ajustes da evolução)
    let variants: Vec<(&str, &str, Vec<usize>, GaConfig)> = vec![
        ("baseline", "defaults (5-6-1, pop 50, 2 eps)", vec![6], d()),
        ("hidden", "no hidden layer (5-1)", vec![], d()),
        ("hidden", "5-2-1", vec![2], d()),
        ("hidden", "5-16-1", vec![16], d()),
        ("hidden", "5-32-1", vec![32], d()),
        ("hidden", "5-16-16-1", vec![16, 16], d()),
        ("episodes", "1 course / eval", vec![6], GaConfig { episodes: 1, ..d() }),
        ("episodes", "5 courses / eval", vec![6], GaConfig { episodes: 5, ..d() }),
        ("episodes", "10 courses / eval", vec![6], GaConfig { episodes: 10, ..d() }),
        ("population", "pop 10", vec![6], GaConfig { pop_size: 10, ..d() }),
        ("population", "pop 200", vec![6], GaConfig { pop_size: 200, ..d() }),
        ("mutation", "std 0.05", vec![6], GaConfig { mutation_std: 0.05, ..d() }),
        ("mutation", "std 2.0", vec![6], GaConfig { mutation_std: 2.0, ..d() }),
        ("mutation", "rate 1.0 (every weight)", vec![6], GaConfig { mutation_rate: 1.0, ..d() }),
        ("selection", "no elitism", vec![6], GaConfig { elite: 0, ..d() }),
        ("selection", "tournament 1 (= random)", vec![6], GaConfig { tournament: 1, ..d() }),
        ("selection", "tournament 10", vec![6], GaConfig { tournament: 10, ..d() }),
        ("selection", "no crossover", vec![6], GaConfig { crossover: false, ..d() }),
        ("fitness", "frames only (no shaping)", vec![6], GaConfig { fitness: Fitness::Frames, ..d() }),
        ("courses", "fixed courses (never change)", vec![6], GaConfig { seed_mode: SeedMode::Fixed, ..d() }),
    ];

    let full = Observer::new(Kind::Full);
    say!("{runs} runs per row, cap {gens} generations\n");
    say!("group       variant                          solved  med gens  med frames  test solved  test mean");
    for (group, label, hidden, ga) in variants {
        if !only.is_empty() && group != only && group != "baseline" {
            continue;
        }
        let s = run_many(&RunSpec { hidden, ga, ..RunSpec::new(&full, runs, gens) });
        say!(
            "{:<11} {:<32} {:>6}  {:>8}  {:>9}M  {:>11}  {:>9}",
            group,
            label,
            format!("{}/{}", s.solved, runs),
            s.med_gens,
            to_fixed(s.med_frames / 1e6, 2),
            pct(s.test_solved[0]),
            to_fixed(s.test_mean[0], 1)
        );
    }
    0
}
