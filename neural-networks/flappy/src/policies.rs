// =============================================================================
// policies.rs — Jogadores que NÃO aprendem. Servem de régua para comparar.
// =============================================================================

use crate::game::Game;
use crate::rng::Rng;

pub fn never_flap(_: &Game) -> bool {
    false
}

pub fn always_flap(_: &Game) -> bool {
    true
}

// Bate as asas ao acaso, com chance p em cada frame.
pub fn random_flap(p: f64, seed: u32) -> impl FnMut(&Game) -> bool {
    let mut rng = Rng::new(seed);
    move |_| rng.next_f64() < p
}

// Regra escrita à mão: "bata se eu estiver abaixo do vão (+ offset)
// e não estiver subindo rápido demais". Lembre: y cresce para baixo.
pub fn heuristic(offset: f64, min_vy: f64) -> impl FnMut(&Game) -> bool {
    move |g| {
        let (p1, _) = g.upcoming();
        g.y > p1.gap_y + offset && g.vy >= min_vy
    }
}

// Só deixa o jogador decidir a cada k frames (como o REINFORCE treina).
pub fn with_repeat<P: FnMut(&Game) -> bool>(mut inner: P, k: u32) -> impl FnMut(&Game) -> bool {
    move |g| g.frame % k == 0 && inner(g)
}
