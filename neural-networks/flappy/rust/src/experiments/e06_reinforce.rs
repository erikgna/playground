// =============================================================================
// 06 — Gradiente de política (REINFORCE) na mesma rede e no mesmo jogo
// (port de 06_reinforce.ts).
//
//   cargo run --release -- reinforce                   # configuração padrão
//   cargo run --release -- reinforce --initBias=0      # p(bater)=0,5 no início
//   cargo run --release -- reinforce --repeat=1        # decide a cada frame
//   cargo run --release -- reinforce --compare=1       # todas as variantes
// =============================================================================

use std::time::Instant;

use flappy_nn::cli::{arg_num, to_fixed};
use flappy_nn::features::{Kind, Observer};
use flappy_nn::game::DEFAULT_GAME;
use flappy_nn::nn::Mlp;
use flappy_nn::policies::with_repeat;
use flappy_nn::reinforce::{train_reinforce, PgConfig};
use flappy_nn::say;
use flappy_nn::sim::{evaluate, fmt_eval, net_policy, test_seeds, EvalSummary};

struct RunOut {
    final_test: EvalSummary,
    first_solved_frames: Option<u64>,
}

// A cada `every` ajustes, avalia a política gulosa (sem sorteio) no teste.
fn run_once(net: &Mlp, obs: &Observer, cfg: &PgConfig, seed: u32, log: bool) -> RunOut {
    let every = arg_num("every", 25.0) as usize;
    let seeds = test_seeds();
    let greedy_eval = |p: &[f64]| evaluate(&mut with_repeat(net_policy(net, p, obs), cfg.action_repeat), &seeds, &DEFAULT_GAME);
    let mut first_solved_frames = None;
    let r = train_reinforce(net, obs, cfg, seed, |s, params| {
        if (s.update + 1) % every != 0 {
            return;
        }
        let e = greedy_eval(params);
        if first_solved_frames.is_none() && e.solved_frac >= 0.8 {
            first_solved_frames = Some(s.frames_used);
        }
        if log {
            say!("{:>6}  {:>6}  {:>7}  {:>8}M   {}", s.update + 1, to_fixed(s.mean_score, 1), to_fixed(s.mean_p, 3), to_fixed(s.frames_used as f64 / 1e6, 2), fmt_eval(&e));
        }
    });
    RunOut { final_test: greedy_eval(&r.params), first_solved_frames }
}

pub fn run() -> i32 {
    let obs = Observer::new(Kind::Full);
    let net = Mlp::new(&[obs.size, arg_num("hidden", 6.0) as usize, 1]);
    let d = PgConfig::default();

    if arg_num("compare", 0.0) == 0.0 {
        let cfg = PgConfig {
            lr: arg_num("lr", d.lr),
            gamma: arg_num("gamma", d.gamma),
            action_repeat: arg_num("repeat", d.action_repeat as f64) as u32,
            init_bias: arg_num("initBias", d.init_bias),
            updates: arg_num("updates", d.updates as f64) as usize,
            batch_episodes: arg_num("batch", d.batch_episodes as f64) as usize,
            ..d
        };
        say!("config {cfg:?}\n");
        say!("update   stoch   p(flap)    frames   greedy test");
        let t = Instant::now();
        let r = run_once(&net, &obs, &cfg, arg_num("seed", 1.0) as u32, true);
        say!("\n{:.1}s. final greedy: {}", t.elapsed().as_secs_f64(), fmt_eval(&r.final_test));
    } else {
        let runs = arg_num("runs", 4.0) as usize;
        let variants: [(&str, PgConfig); 7] = [
            ("default (bias -2, repeat 3, γ .97)", d),
            ("initBias 0 (p=0.5 at start)", PgConfig { init_bias: 0.0, ..d }),
            ("repeat 1 (decide every frame)", PgConfig { action_repeat: 1, ..d }),
            ("repeat 1, γ 0.99", PgConfig { action_repeat: 1, gamma: 0.99, ..d }),
            ("γ 0.8 (short horizon)", PgConfig { gamma: 0.8, ..d }),
            ("lr 0.001", PgConfig { lr: 0.001, ..d }),
            ("lr 0.05", PgConfig { lr: 0.05, ..d }),
        ];
        say!("{} runs per row, {} updates each\n", runs, d.updates);
        say!("variant                              final test solved (per run)     frames to ≥80% (per run)");
        for (name, cfg) in &variants {
            let rs: Vec<RunOut> = (0..runs).map(|i| run_once(&net, &obs, cfg, 100 + i as u32, false)).collect();
            let solved: Vec<String> = rs.iter().map(|r| format!("{:>5}", format!("{}%", to_fixed(r.final_test.solved_frac * 100.0, 0)))).collect();
            let frames: Vec<String> =
                rs.iter().map(|r| r.first_solved_frames.map_or("   -".to_string(), |f| format!("{:>5}", format!("{}M", to_fixed(f as f64 / 1e6, 1))))).collect();
            // padEnd do JS conta unidades UTF-16; aqui contamos caracteres, que dá no mesmo para "γ".
            say!("{} {:<30}  {}", pad_chars(name, 36), solved.join(" "), frames.join(" "));
        }
    }
    0
}

// `{:<36}` do Rust já conta caracteres (não bytes), mas deixo explícito.
fn pad_chars(s: &str, w: usize) -> String {
    let n = s.chars().count();
    if n >= w {
        s.to_string()
    } else {
        format!("{s}{}", " ".repeat(w - n))
    }
}
