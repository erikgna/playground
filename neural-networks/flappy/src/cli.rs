// =============================================================================
// cli.rs — Ferramentas do terminal.
//
// - Lê ajustes como `--seed=7` (arg_num, arg_str).
// - `say!` imprime na tela E salva em results/<experimento>_<data>.txt.
// =============================================================================

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::process::Command;
use std::sync::{Mutex, OnceLock};

static ARGS: OnceLock<HashMap<String, String>> = OnceLock::new();
static LOG: Mutex<Option<(File, String)>> = Mutex::new(None);

// Guarda os ajustes `--chave=valor` passados no terminal. Chamado uma vez em main().
pub fn init_args(raw: &[String]) {
    let mut m = HashMap::new();
    for a in raw {
        if let Some(rest) = a.strip_prefix("--") {
            if let Some((k, v)) = rest.split_once('=') {
                m.insert(k.to_string(), v.to_string());
            }
        }
    }
    let _ = ARGS.set(m);
}

fn args() -> &'static HashMap<String, String> {
    ARGS.get_or_init(HashMap::new)
}

// Lê um ajuste numérico; se não foi passado, usa o padrão `d`.
pub fn arg_num(k: &str, d: f64) -> f64 {
    match args().get(k) {
        Some(v) => v.parse().unwrap_or_else(|_| panic!("--{k}={v}: not a number")),
        None => d,
    }
}

pub fn arg_str(k: &str, d: &str) -> String {
    args().get(k).cloned().unwrap_or_else(|| d.to_string())
}

// Data e hora locais, pedidas ao comando `date` do sistema.
fn date(fmt: &str) -> String {
    Command::new("date")
        .arg(fmt)
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "unknown-date".into())
}

// Abre o arquivo em results/ onde cada `say!` será copiado. Desligue com --save=0.
pub fn save_output(script: &str, raw_args: &[String]) {
    if arg_num("save", 1.0) == 0.0 {
        return;
    }
    let file = format!("results/{}_{}.txt", script, date("+%Y-%m-%d_%H-%M-%S"));
    fs::create_dir_all("results").expect("create results/");
    let mut f = OpenOptions::new().create(true).append(true).open(&file).expect("open results file");
    let a = if raw_args.is_empty() { "(padrão)".to_string() } else { raw_args.join(" ") };
    writeln!(f, "# {}  {}  argumentos: {}\n", script, date("+%Y-%m-%dT%H:%M:%S%z"), a).unwrap();
    *LOG.lock().unwrap() = Some((f, file));
}

pub fn log_line(s: &str) {
    println!("{s}");
    if let Some((f, _)) = LOG.lock().unwrap().as_mut() {
        writeln!(f, "{s}").unwrap();
    }
}

// No final, avisa onde a saída ficou salva.
pub fn finish() {
    if let Some((_, file)) = LOG.lock().unwrap().take() {
        println!("\n(saída salva em {file})");
    }
}

// Formata um número com `d` casas decimais.
//
// Por que não usar só `format!("{:.1}", x)`: num empate exato (6.25 com 1 casa)
// o Rust arredonda para "6.2" e a versão original (TypeScript) para "6.3".
// Esta função arredonda para cima, para os números baterem com os antigos.
pub fn to_fixed(x: f64, d: usize) -> String {
    let sign = if x < 0.0 { "-" } else { "" };
    let m = x.abs();
    let rounded = format!("{m:.d$}");
    // Empate = depois da casa d vem exatamente "5000...0".
    let long = format!("{:.*}", d + 30, m);
    let tail = &long[long.len() - 30..];
    let tie = tail.starts_with('5') && tail[1..].bytes().all(|b| b == b'0');
    if tie && rounded.parse::<f64>().unwrap() < m {
        let up = rounded.parse::<f64>().unwrap() + 10f64.powi(-(d as i32));
        return format!("{sign}{up:.d$}");
    }
    format!("{sign}{rounded}")
}

// say!("...") = println!, mas também salva em results/.
#[macro_export]
macro_rules! say {
    () => { $crate::cli::log_line("") };
    ($($t:tt)*) => { $crate::cli::log_line(&format!($($t)*)) };
}

#[cfg(test)]
mod tests {
    use super::to_fixed;

    // Valores esperados conferidos no JavaScript: (6.25).toFixed(1) === "6.3" etc.
    #[test]
    fn to_fixed_matches_js() {
        assert_eq!(to_fixed(6.25, 1), "6.3"); // empate exato: JS arredonda para cima
        assert_eq!(to_fixed(61.25, 1), "61.3");
        assert_eq!(to_fixed(0.125, 2), "0.13");
        assert_eq!(to_fixed(2.5, 0), "3");
        assert_eq!(to_fixed(-2.5, 0), "-3"); // magnitude para cima
        assert_eq!(to_fixed(1.005, 2), "1.00"); // 1.005 é na verdade 1.00499..., não é empate
        assert_eq!(to_fixed(-0.001, 2), "-0.00");
        assert_eq!(to_fixed(99.9333, 1), "99.9");
        assert_eq!(to_fixed(135.0, 0), "135");
    }
}
