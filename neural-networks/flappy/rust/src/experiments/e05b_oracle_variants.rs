// =============================================================================
// 05b — A variante sequer tem solução? Oráculo exato + regra à mão em cada
// variante do jogo (port de 05b_oracle_variants.ts).
//
//   cargo run --release -- oracle-variants --seeds=30
// =============================================================================

use flappy_nn::cli::arg_num;
use flappy_nn::oracle::beatable;
use flappy_nn::policies::heuristic;
use flappy_nn::say;
use flappy_nn::sim::{evaluate, test_seeds};

use super::e05_generalize::test_variants;
use super::harness::pct;

pub fn run() -> i32 {
    let n = arg_num("seeds", 10.0) as usize;
    let seeds: Vec<u32> = test_seeds().into_iter().take(n).collect();
    say!("first {n} test seeds\n");
    say!("variant        oracle beatable   heuristic solved");
    for (name, g) in test_variants() {
        let ok = seeds
            .iter()
            .map(|&s| beatable(s, &g).map(|r| r.beatable))
            .collect::<Result<Vec<bool>, String>>()
            .map_or("n/a (off grid)".to_string(), |v| format!("{}/{}", v.iter().filter(|&&b| b).count(), n));
        say!("{:<14} {:>15}   {:>16}", name, ok, pct(evaluate(&mut heuristic(20.0, -4.0), &seeds, &g).solved_frac));
    }
    0
}
