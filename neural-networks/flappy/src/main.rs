// =============================================================================
// main.rs — Ponto de entrada. O primeiro argumento diz qual experimento rodar.
//
//   cargo run --release -- sanity
//   cargo run --release -- ga --hidden=2 --seed=7
//
// O que cada experimento mede: POC.md, seção 5.
// =============================================================================

mod experiments;

use experiments::*;

// (nome no terminal, nome do arquivo de saída, função que roda o experimento)
const EXPERIMENTS: &[(&str, &str, fn() -> i32)] = &[
    ("sanity", "00_sanity", e00_sanity::run),
    ("baselines", "01_baselines", e01_baselines::run),
    ("ga", "02_ga", e02_ga::run),
    ("ablation", "03_ablation", e03_ablation::run),
    ("inputs", "04_inputs", e04_inputs::run),
    ("generalize", "05_generalize", e05_generalize::run),
    ("oracle-variants", "05b_oracle_variants", e05b_oracle_variants::run),
    ("reinforce", "06_reinforce", e06_reinforce::run),
    ("inspect", "07_inspect", e07_inspect::run),
];

fn main() {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let Some((_, script, run)) = argv.first().and_then(|name| EXPERIMENTS.iter().find(|e| e.0 == name)) else {
        eprintln!("uso: flappy-nn <experimento> [--chave=valor ...]\n\nexperimentos:");
        for (name, script, _) in EXPERIMENTS {
            eprintln!("  {name:<16} ({script})");
        }
        std::process::exit(2);
    };
    let rest = &argv[1..];
    flappy_nn::cli::init_args(rest);
    flappy_nn::cli::save_output(script, rest);
    let code = run();
    flappy_nn::cli::finish();
    std::process::exit(code);
}
