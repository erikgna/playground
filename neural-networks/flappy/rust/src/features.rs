// =============================================================================
// features.rs — O que a rede "enxerga" (port de src/features.ts).
//
// Diferença de forma: em TS um Observer é um objeto com uma função observe()
// que devolve um array novo a cada frame. Aqui é uma struct com um `kind` e
// observe() ESCREVE em um buffer de quem chama (sem alocar por frame).
//
// O observador com ruído tem ESTADO (o gerador aleatório), e esse estado é
// compartilhado por todos que usam o mesmo observador, entre execuções
// inclusive, exatamente como a closure de noisy() em TS. Para isso o gerador
// fica em uma `Cell`: dá para avançá-lo com `&self`.
// =============================================================================

use std::cell::Cell;

use crate::game::Game;
use crate::rng::Rng;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Full,       // y, vy, dx, dy1, dy2 (normalizados)
    Minimal,    // vy, dy1
    NoVelocity, // full sem vy
    Blind,      // y, vy, dx
    Raw,        // full em pixels crus
}

pub struct Observer {
    pub name: String,
    pub size: usize,
    kind: Kind,
    noise: Option<(f64, Cell<Rng>)>,
}

impl Observer {
    pub fn new(kind: Kind) -> Self {
        let (name, size) = match kind {
            Kind::Full => ("full", 5),
            Kind::Minimal => ("minimal", 2),
            Kind::NoVelocity => ("no-velocity", 4),
            Kind::Blind => ("blind", 3),
            Kind::Raw => ("raw-pixels", 5),
        };
        Observer { name: name.into(), size, kind, noise: None }
    }

    // Ruído gaussiano de sensor somado a cada número (std na escala normalizada).
    pub fn noisy(kind: Kind, std: f64, seed: u32) -> Self {
        let base = Self::new(kind);
        Observer {
            name: format!("{}+noise({})", base.name, std),
            noise: Some((std, Cell::new(Rng::new(seed)))),
            ..base
        }
    }

    pub fn by_name(name: &str) -> Option<Self> {
        [Kind::Full, Kind::Minimal, Kind::NoVelocity, Kind::Blind, Kind::Raw]
            .into_iter()
            .map(Self::new)
            .find(|o| o.name == name)
    }

    // Escreve `self.size` números em out[..size].
    pub fn observe(&self, g: &Game, out: &mut [f64]) {
        let c = &g.cfg;
        let (p1, p2) = g.upcoming();
        let full = [
            g.y / c.height,
            g.vy / c.max_fall_speed,
            (p1.x - c.bird_x) / c.width,
            (p1.gap_y - g.y) / c.height,
            (p2.gap_y - g.y) / c.height,
        ];
        match self.kind {
            Kind::Full => out[..5].copy_from_slice(&full),
            Kind::Minimal => {
                out[0] = full[1];
                out[1] = full[3];
            }
            Kind::NoVelocity => {
                out[0] = full[0];
                out[1..4].copy_from_slice(&full[2..5]);
            }
            Kind::Blind => out[..3].copy_from_slice(&full[..3]),
            Kind::Raw => {
                out[..5].copy_from_slice(&[g.y, g.vy, p1.x - c.bird_x, p1.gap_y - g.y, p2.gap_y - g.y]);
            }
        }
        if let Some((std, cell)) = &self.noise {
            let mut rng = cell.get();
            for v in &mut out[..self.size] {
                *v += std * rng.gaussian();
            }
            cell.set(rng);
        }
    }
}
