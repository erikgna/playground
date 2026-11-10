// =============================================================================
// oracle.rs — Este percurso tem solução, para ALGUÉM? (port de src/oracle.ts)
//
// Busca exata sobre o conjunto de estados (y, vy) alcançáveis, frame a frame,
// em um mapa de bits. Por que isso é exato e viável está explicado em oracle.ts.
// =============================================================================

use crate::game::{Game, GameConfig};

#[derive(Clone, Copy, Debug)]
pub struct OracleResult {
    pub beatable: bool,
    pub dies_at_frame: u32,
    pub peak_states: usize,
}

// Err = a física não cabe na grade exata (o oráculo recusa em vez de aproximar).
pub fn beatable(seed: u32, cfg: &GameConfig) -> Result<OracleResult, String> {
    // Um Game normal só como gerador de canos, sem limite de frames.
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

    let mut cur = vec![false; ny_cells * nv];
    let mut nxt = vec![false; ny_cells * nv];
    cur[yi(course.y) * nv + vi(0.0)] = true;
    let mut peak = 1;

    for f in 0..cfg.max_frames {
        // Avança os canos; o pássaro do `course` é mantido vivo e parado à força.
        course.step(false);
        course.alive = true;
        course.y = cfg.height / 2.0;
        course.vy = 0.0;

        // Intervalo de y permitido neste frame (espelha Game::collides).
        let mut lo = r;
        let mut hi = cfg.height - r;
        for p in &course.pipes {
            if cfg.bird_x + r > p.x && cfg.bird_x - r < p.x + cfg.pipe_width {
                lo = lo.max(p.gap_y - cfg.pipe_gap / 2.0 + r);
                hi = hi.min(p.gap_y + cfg.pipe_gap / 2.0 - r);
            }
        }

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
