// =============================================================================
// 05 — Funciona em outros jogos? Treina com uma física e testa com outras.
//
//   cargo run --release -- generalize
// =============================================================================

use flappy_nn::cli::arg_num;
use flappy_nn::features::{Kind, Observer};
use flappy_nn::game::{GameConfig, DEFAULT_GAME};
use flappy_nn::say;

use super::harness::{game_with, pct, run_many, RunSpec};

// As variações do jogo usadas no teste.
pub fn test_variants() -> Vec<(&'static str, GameConfig)> {
    vec![
        ("default", DEFAULT_GAME),
        ("gap 120", game_with(|g| g.pipe_gap = 120.0)),
        ("gap 100", game_with(|g| g.pipe_gap = 100.0)),
        ("gravity 0.8", game_with(|g| g.gravity = 0.8)),
        ("gravity 0.4", game_with(|g| g.gravity = 0.4)),
        ("speed 4", game_with(|g| g.pipe_speed = 4.0)),
        ("spacing 180", game_with(|g| g.pipe_spacing = 180.0)),
    ]
}

pub fn run() -> i32 {
    let runs = arg_num("runs", 8.0) as usize;
    let gens = arg_num("gens", 150.0) as usize;
    let tests = test_variants();
    let trains = [
        ("train default", DEFAULT_GAME),
        ("train gap 120", game_with(|g| g.pipe_gap = 120.0)),
        ("train gap 100", game_with(|g| g.pipe_gap = 100.0)),
        ("train speed 4", game_with(|g| g.pipe_speed = 4.0)),
        ("train spacing 180", game_with(|g| g.pipe_spacing = 180.0)),
    ];
    let full = Observer::new(Kind::Full);
    say!("{runs} runs per row. Cells = median % of held-out courses survived.\n");
    say!("{:<18}{}", "", tests.iter().map(|(n, _)| format!("{n:>12}")).collect::<String>());
    for (name, train_game) in trains {
        let s = run_many(&RunSpec { train_game, test_games: tests.iter().map(|t| t.1).collect(), ..RunSpec::new(&full, runs, gens) });
        say!("{:<18}{}   ({}/{} solved training)", name, s.test_solved.iter().map(|&x| format!("{:>12}", pct(x))).collect::<String>(), s.solved, runs);
    }
    0
}
