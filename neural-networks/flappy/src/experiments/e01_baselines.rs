// =============================================================================
// 01 — Quanto é uma nota boa? Jogadores que não aprendem + o oráculo.
// Qualquer resultado da rede só vale algo se for melhor que estes.
//
//   cargo run --release -- baselines               # inclui o oráculo
//   cargo run --release -- baselines --oracle=0    # pula o oráculo
// =============================================================================

use std::time::Instant;

use flappy_nn::cli::arg_num;
use flappy_nn::game::DEFAULT_GAME;
use flappy_nn::oracle::beatable;
use flappy_nn::policies::{always_flap, heuristic, never_flap, random_flap};
use flappy_nn::say;
use flappy_nn::sim::{evaluate, fmt_eval, test_seeds};

pub fn run() -> i32 {
    let seeds = test_seeds();
    let g = &DEFAULT_GAME;
    let rows = [
        ("never flap", evaluate(&mut never_flap, &seeds, g)),
        ("always flap", evaluate(&mut always_flap, &seeds, g)),
        ("random p=0.5", evaluate(&mut random_flap(0.5, 7), &seeds, g)),
        ("random p=0.1", evaluate(&mut random_flap(0.1, 7), &seeds, g)),
        ("heuristic vy>=0 (v1)", evaluate(&mut heuristic(10.0, 0.0), &seeds, g)),
        ("heuristic off=0 vy>=-4", evaluate(&mut heuristic(0.0, -4.0), &seeds, g)),
        ("heuristic off=20 vy>=-4", evaluate(&mut heuristic(20.0, -4.0), &seeds, g)),
        ("heuristic off=20 vy>=-6", evaluate(&mut heuristic(20.0, -6.0), &seeds, g)),
    ];
    say!("policy                   test set (30 held-out seeds, max ≈136 pipes)");
    for (name, e) in &rows {
        say!("{:<24} {}", name, fmt_eval(e));
    }

    if arg_num("oracle", 1.0) != 0.0 {
        let t = Instant::now();
        let n = seeds.iter().filter(|&&s| beatable(s, g).unwrap().beatable).count();
        say!("\noracle: {}/{} test courses are beatable by SOME flap sequence  ({:.0}s, skip with --oracle=0)", n, seeds.len(), t.elapsed().as_secs_f64());
    }
    0
}
