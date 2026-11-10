// =============================================================================
// 00 — Testar o equipamento antes de usá-lo (port de 00_sanity.ts).
//
//   cargo run --release -- sanity
//
//  1. Checagem de gradiente: backward() == diferenças finitas de forward()?
//  2. Determinismo: mesma semente -> mesmo jogo, mesma execução do GA.
//  3. predict() == forward().
//  4. O oráculo diz "sim" para um percurso normal e "não" para um impossível.
//  5. (só no Rust) A mesma sequência do mulberry32 que o TS produz.
// =============================================================================

use flappy_nn::features::{Kind, Observer};
use flappy_nn::game::{Game, GameConfig, DEFAULT_GAME};
use flappy_nn::neuroevolution::{evolve, EvolveOptions, GaConfig};
use flappy_nn::nn::{Activation, Mlp};
use flappy_nn::oracle::beatable;
use flappy_nn::rng::Rng;
use flappy_nn::say;

pub fn run() -> i32 {
    let mut failures = 0;
    let mut check = |name: &str, ok: bool, detail: String| {
        say!("{}  {}{}", if ok { "PASS" } else { "FAIL" }, name, if detail.is_empty() { String::new() } else { format!("  {detail}") });
        if !ok {
            failures += 1;
        }
    };

    // --- 1. checagem de gradiente ---------------------------------------------
    for activation in [Activation::Tanh, Activation::Relu] {
        let mut rng = Rng::new(123);
        let net = Mlp::with_activation(&[5, 7, 4, 1], activation);
        let p = net.init(&mut rng, 0.0);
        let x: Vec<f64> = (0..5).map(|_| rng.gaussian()).collect();
        let f = |q: &[f64]| net.forward(q, &x)[net.layers()][0];

        let mut grad = vec![0.0; net.param_count];
        net.backward(&p, &net.forward(&p, &x), &[1.0], &mut grad);

        let mut worst: f64 = 0.0;
        let h = 1e-5;
        for k in 0..p.len() {
            let mut plus = p.clone();
            let mut minus = p.clone();
            plus[k] += h;
            minus[k] -= h;
            let num = (f(&plus) - f(&minus)) / (2.0 * h);
            let rel = (num - grad[k]).abs() / 1e-8f64.max(num.abs() + grad[k].abs());
            worst = worst.max(rel);
        }
        let name = if activation == Activation::Tanh { "tanh" } else { "relu" };
        check(&format!("gradcheck {name} ({} params)", net.param_count), worst < 1e-4, format!("worst relative error {worst:.2e}"));
    }

    // --- 2. determinismo --------------------------------------------------------
    let a = Game::new(DEFAULT_GAME, 99);
    let b = Game::new(DEFAULT_GAME, 99);
    check("same seed -> same pipes", a.pipes.iter().zip(&b.pipes).all(|(p, q)| p.gap_y == q.gap_y), String::new());
    let c = Game::new(DEFAULT_GAME, 100);
    check("different seed -> different pipes", a.pipes[0].gap_y != c.pipes[0].gap_y, String::new());

    let full = Observer::new(Kind::Full);
    let net = Mlp::new(&[full.size, 6, 1]);
    let opts = EvolveOptions { seed: 5, ga: GaConfig { generations: 5, ..Default::default() }, ..EvolveOptions::new(&net, &full) };
    let r1 = evolve(&opts, |_| {});
    let r2 = evolve(&opts, |_| {});
    check("same seed -> identical GA run", r1.history.iter().zip(&r2.history).all(|(x, y)| x.best == y.best), String::new());

    // --- 3. predict == forward ----------------------------------------------------
    {
        let mut rng = Rng::new(3);
        let p = net.init(&mut rng, 0.0);
        let mut max_diff: f64 = 0.0;
        for _ in 0..1000 {
            let x: Vec<f64> = (0..full.size).map(|_| rng.gaussian()).collect();
            max_diff = max_diff.max((net.predict(&p, &x) - net.forward(&p, &x)[net.layers()][0]).abs());
        }
        check("predict() matches forward()", max_diff == 0.0, format!("max diff {max_diff}"));
    }

    // --- 4. o jogo tem solução ----------------------------------------------------
    let o = beatable(1, &DEFAULT_GAME).unwrap();
    check("oracle: seed 1 is beatable", o.beatable, format!("peak reachable states {}", o.peak_states));
    let imp = beatable(1, &GameConfig { pipe_gap: 20.0, max_frames: 500, ..DEFAULT_GAME }).unwrap();
    check("oracle: 20px gap is impossible", !imp.beatable, format!("no surviving state after frame {}", imp.dies_at_frame));

    // --- 5. paridade com o TS -----------------------------------------------------
    // Valores impressos por `mulberry32(1)` no Node (os 3 primeiros). Se o port
    // do gerador estiver errado, NENHUM número abaixo bate com o README.
    let mut rng = Rng::new(1);
    let got: Vec<f64> = (0..3).map(|_| rng.next_f64()).collect();
    let want = [0.6270739405881613, 0.002735721180215478, 0.5274470399599522];
    check("mulberry32(1) matches the TS sequence", got == want, format!("{got:?}"));

    say!("{}", if failures == 0 { "\nall checks passed".to_string() } else { format!("\n{failures} check(s) failed") });
    if failures == 0 {
        0
    } else {
        1
    }
}
