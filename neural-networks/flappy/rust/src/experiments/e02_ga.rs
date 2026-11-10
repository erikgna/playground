// =============================================================================
// 02 — Neuroevolução: uma execução, com cada geração impressa (port de 02_ga.ts).
//
//   cargo run --release -- ga --hidden=6 --pop=50 --seed=1 --gens=100
//
// Salva o campeão em out/champion.json, no mesmo formato da versão TS: dá para
// importá-lo no visualizador (../web/index.html) ou abri-lo com `inspect`.
// =============================================================================

use std::fs;
use std::time::Instant;

use flappy_nn::cli::{arg_num, to_fixed};
use flappy_nn::features::{Kind, Observer};
use flappy_nn::game::DEFAULT_GAME;
use flappy_nn::neuroevolution::{evolve, EvolveOptions, GaConfig};
use flappy_nn::nn::Mlp;
use flappy_nn::say;
use flappy_nn::sim::{evaluate, fmt_eval, net_policy, test_seeds};

pub fn run() -> i32 {
    let full = Observer::new(Kind::Full);
    let hidden = arg_num("hidden", 6.0) as usize;
    let net = Mlp::new(&if hidden > 0 { vec![full.size, hidden, 1] } else { vec![full.size, 1] });
    let sizes: Vec<String> = net.sizes.iter().map(|s| s.to_string()).collect();
    say!("network {}  ({} params)\n", sizes.join("-"), net.param_count);
    say!("gen   best fit   mean fit   best pipes   frames simulated");

    let t = Instant::now();
    let opts = EvolveOptions {
        seed: arg_num("seed", 1.0) as u32,
        ga: GaConfig { pop_size: arg_num("pop", 50.0) as usize, generations: arg_num("gens", 100.0) as usize, ..Default::default() },
        ..EvolveOptions::new(&net, &full)
    };
    let r = evolve(&opts, |s| {
        say!(
            "{:>3}  {:>9}  {:>9}  {:>11}{}  {:>10}M",
            s.gen,
            to_fixed(s.best, 0),
            to_fixed(s.mean, 0),
            to_fixed(s.best_score, 1),
            if s.best_solved { '*' } else { ' ' },
            to_fixed(s.frames_used as f64 / 1e6, 2)
        );
    });
    let secs = t.elapsed().as_secs_f64();
    say!("\n* = champion hit the frame cap on every training course");
    say!(
        "first solved at gen {}, {:.1}M frames, {:.1}s ({:.1}M frames/s)",
        r.solved_at_gen.map_or("never".to_string(), |g| g.to_string()),
        r.frames_used as f64 / 1e6,
        secs,
        r.frames_used as f64 / secs / 1e6
    );
    let e = evaluate(&mut net_policy(&net, &r.champion, &full), &test_seeds(), &DEFAULT_GAME);
    say!("champion on held-out test: {}", fmt_eval(&e));

    // JSON escrito à mão (sem serde). O `{}` de f64 em Rust é "o menor texto que
    // volta ao mesmo número", como o JSON.stringify do JS: nada se perde.
    let params: Vec<String> = r.champion.iter().map(|p| format!("{p:?}")).collect();
    let json = format!("{{\"sizes\":[{}],\"observer\":\"{}\",\"params\":[{}]}}", net.sizes.iter().map(|s| s.to_string()).collect::<Vec<_>>().join(","), full.name, params.join(","));
    fs::create_dir_all("out").unwrap();
    fs::write("out/champion.json", json).unwrap();
    say!("saved out/champion.json");
    0
}
