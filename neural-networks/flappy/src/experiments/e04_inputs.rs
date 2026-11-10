// =============================================================================
// 04 — O que a rede enxerga importa mais que o tamanho dela.
// Mesma rede e mesmo treino; só mudam as entradas (ver features.rs).
//
//   cargo run --release -- inputs
// =============================================================================

use flappy_nn::cli::{arg_num, to_fixed};
use flappy_nn::features::{Kind, Observer};
use flappy_nn::say;

use super::harness::{pct, run_many, RunSpec};

pub fn run() -> i32 {
    let runs = arg_num("runs", 8.0) as usize;
    let gens = arg_num("gens", 150.0) as usize;
    let observers = [
        Observer::new(Kind::Full),
        Observer::new(Kind::Minimal),
        Observer::new(Kind::NoVelocity),
        Observer::new(Kind::Blind),
        Observer::new(Kind::Raw),
        Observer::noisy(Kind::Full, 0.02, 42),
        Observer::noisy(Kind::Full, 0.05, 42),
        Observer::noisy(Kind::Full, 0.1, 42),
    ];
    say!("{runs} runs per row, cap {gens} generations\n");
    say!("inputs                 solved  med gens  test solved  test mean");
    for obs in &observers {
        let s = run_many(&RunSpec::new(obs, runs, gens));
        say!("{:<22} {:>6}  {:>8}  {:>11}  {:>9}", obs.name, format!("{}/{}", s.solved, runs), s.med_gens, pct(s.test_solved[0]), to_fixed(s.test_mean[0], 1));
    }
    0
}
