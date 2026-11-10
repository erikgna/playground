// =============================================================================
// oracle.rs — O oráculo: este percurso tem solução?
//
// Ideia: a física só usa múltiplos de 0,5, então o pássaro só pode estar num
// número finito de situações (altura, velocidade). O oráculo marca TODAS as
// situações possíveis num quadriculado e, a cada frame:
//   1. a partir de cada uma, tenta "bater" e "não bater";
//   2. descarta as que batem em algo.
// Se não sobrar nenhuma, o percurso é impossível. Se sobrar até o fim, tem solução.
// É uma resposta exata, não um palpite. Mais em POC.md, seção 5.2.
// =============================================================================

use crate::game::{Game, GameConfig};

#[derive(Clone, Copy, Debug)]
pub struct OracleResult {
    pub beatable: bool,     // tem solução?
    pub dies_at_frame: u32, // se não tem: em que frame todas as opções morreram
    pub peak_states: usize, // maior número de situações possíveis ao mesmo tempo
}

// Devolve erro se a física não usar múltiplos de 0,5 (aí o oráculo não seria exato).
pub fn beatable(seed: u32, cfg: &GameConfig) -> Result<OracleResult, String> {
    // Usa um jogo normal só para mover os canos (o pássaro dele é ignorado).
    let mut course = Game::new(GameConfig { max_frames: u32::MAX, ..*cfg }, seed);
    let r = cfg.bird_radius;
    let q = cfg.gravity;
    let on_grid = |x: f64| (x / q - (x / q).round()).abs() < 1e-9;
    if ![cfg.flap_velocity, cfg.max_fall_speed, cfg.height / 2.0].into_iter().all(on_grid) {
        return Err(format!("oracle: config not on a {q} grid"));
    }
    let v_min = cfg.flap_velocity + cfg.gravity;
    let ny_cells = (cfg.height / q).round() as usize + 1;
    let nv = ((cfg.max_fall_speed - v_min) / q).round() as usize + 1;
    let yi = |y: f64| (y / q).round() as usize;
    let vi = |v: f64| ((v - v_min) / q).round() as usize;

    // Quadriculado: cur[altura, velocidade] = true se essa situação é possível agora.
    let mut cur = vec![false; ny_cells * nv];
    let mut nxt = vec![false; ny_cells * nv];
    cur[yi(course.y) * nv + vi(0.0)] = true;
    let mut peak = 1;

    for f in 0..cfg.max_frames {
        // Avança os canos (o pássaro deste jogo é mantido parado e vivo à força).
        course.step(false);
        course.alive = true;
        course.y = cfg.height / 2.0;
        course.vy = 0.0;

        // Alturas seguras neste frame: entre `lo` e `hi` (mesma regra de Game::collides).
        let mut lo = r;
        let mut hi = cfg.height - r;
        for p in &course.pipes {
            if cfg.bird_x + r > p.x && cfg.bird_x - r < p.x + cfg.pipe_width {
                lo = lo.max(p.gap_y - cfg.pipe_gap / 2.0 + r);
                hi = hi.min(p.gap_y + cfg.pipe_gap / 2.0 - r);
            }
        }

        // De cada situação possível, tenta bater e não bater.
        nxt.fill(false);
        let mut count = 0;
        for iy in 0..ny_cells {
            let row = iy * nv;
            for iv in 0..nv {
                if !cur[row + iv] {
                    continue;
                }
                let y = iy as f64 * q;
                let vy = iv as f64 * q + v_min;
                for flap in [false, true] {
                    let v = (if flap { cfg.flap_velocity } else { vy } + cfg.gravity).min(cfg.max_fall_speed);
                    let ny = y + v;
                    if ny < lo || ny > hi {
                        continue; // bateu
                    }
                    let k = yi(ny) * nv + vi(v);
                    if !nxt[k] {
                        nxt[k] = true;
                        count += 1;
                    }
                }
            }
        }
        if count == 0 {
            return Ok(OracleResult { beatable: false, dies_at_frame: f, peak_states: peak });
        }
        peak = peak.max(count);
        std::mem::swap(&mut cur, &mut nxt);
    }
    Ok(OracleResult { beatable: true, dies_at_frame: cfg.max_frames, peak_states: peak })
}
