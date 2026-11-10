// =============================================================================
// 07 — Abrir a caixa: o que a rede aprendeu?
//
// Mostra 3 coisas da melhor rede do `ga` (lida de out/champion.json):
//   0. os pesos crus;
//   1. um mapa de quando ela bate as asas;
//   2. em que tipo de cano ela mais morre.
//
//   cargo run --release -- ga && cargo run --release -- inspect
// =============================================================================

use std::fs;

use flappy_nn::cli::{arg_num, to_fixed};
use flappy_nn::features::{Kind, Observer};
use flappy_nn::game::{Game, DEFAULT_GAME};
use flappy_nn::nn::{sigmoid, Mlp};
use flappy_nn::say;

// Lê a lista de números de "chave":[ ... ] no champion.json.
// Simples de propósito: só entende o formato que o `ga` grava.
fn number_array(json: &str, key: &str) -> Option<Vec<f64>> {
    let start = json.find(&format!("\"{key}\""))?;
    let rest = &json[start..];
    let open = rest.find('[')?;
    let close = rest[open..].find(']')? + open;
    rest[open + 1..close].split(',').filter(|s| !s.trim().is_empty()).map(|s| s.trim().parse().ok()).collect()
}

pub fn run() -> i32 {
    let Ok(json) = fs::read_to_string("out/champion.json") else {
        say!("out/champion.json not found. Run `cargo run --release -- ga` first.");
        return 1;
    };
    let (Some(sizes), Some(params)) = (number_array(&json, "sizes"), number_array(&json, "params")) else {
        say!("out/champion.json: could not read `sizes` and `params`.");
        return 1;
    };
    let full = Observer::new(Kind::Full);
    let sizes: Vec<usize> = sizes.iter().map(|&s| s as usize).collect();
    if sizes[0] != full.size {
        say!("out/champion.json has {} inputs; inspect only supports the {} full inputs.", sizes[0], full.size);
        return 1;
    }
    let net = Mlp::new(&sizes);
    if params.len() != net.param_count {
        say!("out/champion.json: expected {} params, found {}.", net.param_count, params.len());
        return 1;
    }
    let c = DEFAULT_GAME;

    // --- 0. pesos crus ------------------------------------------------------------
    let names = ["y", "vy", "dx", "dy1", "dy2"];
    say!("network {}\n", sizes.iter().map(|s| s.to_string()).collect::<Vec<_>>().join("-"));
    let mut off = 0;
    for l in 0..net.layers() {
        let (nin, nout) = (sizes[l], sizes[l + 1]);
        say!("layer {} weights (rows = neurons, cols = {} | bias)", l, if l == 0 { names.join(" ") } else { "hidden".into() });
        for o in 0..nout {
            let w: String = (0..nin).map(|i| format!("{:>7}", to_fixed(params[off + o * nin + i], 2))).collect();
            say!("  n{}: {}  | {:>6}", o, w, to_fixed(params[off + nout * nin + o], 2));
        }
        off += nout * nin + nout;
    }

    // --- 1. mapa: chance de bater para cada (posição do vão, velocidade) -----------
    say!("\np(flap) — rows: dy1 = (gapY - y)/H, cols: vy (px/frame).  y=0.5, dx=0.3, dy2=dy1");
    say!("  #: >0.9   +: 0.5-0.9   .: 0.1-0.5   (blank): <0.1");
    let vys: Vec<i32> = (0..21).map(|i| -8 + i).collect();
    say!("          {}", vys.iter().map(|v| if v % 4 == 0 { format!("{v:>3}") } else { "   ".into() }).collect::<String>());
    // Linhas: de "vão bem abaixo" (+0,3) até "vão bem acima" (-0,3).
    let mut dy: f64 = 0.3;
    while dy >= -0.3001 {
        let row: String = vys
            .iter()
            .map(|&vy| {
                let p = sigmoid(net.predict(&params, &[0.5, vy as f64 / c.max_fall_speed, 0.3, dy, dy]));
                if p > 0.9 {
                    "  #"
                } else if p > 0.5 {
                    "  +"
                } else if p > 0.1 {
                    "  ."
                } else {
                    "   "
                }
            })
            .collect();
        let mark = if dy > 0.001 { 'v' } else if dy < -0.001 { '^' } else { '=' };
        say!("{:>7} {} {}", to_fixed(dy, 2), mark, row);
        dy -= 0.04;
    }
    say!("  (v = gap is below the bird, ^ = gap is above)");

    // --- 2. onde ela morre: agrupa por tamanho do salto até o próximo vão ----------
    let n = arg_num("seeds", 300.0) as u32;
    let bins = [-330.0, -200.0, -100.0, 0.0, 100.0, 200.0, 330.0];
    let bin_of = |d: f64| -> usize { (0..bins.len()).find(|&i| d >= bins[i] && d < *bins.get(i + 1).unwrap_or(&f64::INFINITY)).unwrap_or(0) };
    let mut deaths = vec![0u32; bins.len() - 1];
    let mut seen = vec![0u32; bins.len() - 1];
    let mut solved = 0;
    let mut buf = [0.0; 5];
    for s in 0..n {
        let mut g = Game::new(c, 800_000_000 + s);
        let mut prev_gap = c.height / 2.0;
        let mut target = g.upcoming().0;
        while g.alive {
            full.observe(&g, &mut buf);
            let flap = net.predict(&params, &buf) > 0.0;
            g.step(flap);
            let next = g.upcoming().0;
            if next.id != target.id {
                seen[bin_of(target.gap_y - next.gap_y)] += 1;
                prev_gap = target.gap_y;
                target = next;
            }
        }
        if g.truncated {
            solved += 1;
        } else {
            deaths[bin_of(prev_gap - target.gap_y)] += 1;
        }
    }
    say!("\ndeaths over {n} fresh courses ({solved} survived to the cap)");
    say!("jump to next gap (px, + = next gap is HIGHER)   transitions   deaths   death rate");
    for i in 0..bins.len() - 1 {
        let rate = if seen[i] > 0 { deaths[i] as f64 / seen[i] as f64 * 100.0 } else { 0.0 };
        say!("  [{:>4}, {:>4}){}{:>8}  {:>7}   {:>7}%", bins[i], bins[i + 1], " ".repeat(28), seen[i], deaths[i], to_fixed(rate, 2));
    }
    0
}
