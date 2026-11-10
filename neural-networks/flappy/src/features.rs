// =============================================================================
// features.rs — O que a rede "enxerga" do jogo.
//
// A rede não vê a tela. Ela recebe alguns números que resumem a situação.
// Há várias opções (Kind) para o experimento `inputs` comparar.
//
// Os números são divididos pelo tamanho da tela para ficarem perto de -1..+1
// (isso se chama NORMALIZAR), exceto na opção Raw.
// =============================================================================

use std::cell::Cell;

use crate::game::Game;
use crate::rng::Rng;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Full,       // tudo: altura, velocidade, distância ao cano, vão atual, próximo vão
    Minimal,    // só velocidade e vão atual
    NoVelocity, // tudo menos a velocidade
    Blind,      // "cega": não sabe onde está o vão
    Raw,        // tudo, mas em pixels, sem normalizar
}

pub struct Observer {
    pub name: String,
    pub size: usize,
    kind: Kind,
    // Ruído opcional: (tamanho, gerador). O gerador fica numa Cell para poder
    // avançar mesmo quando o observador é só lido (&self).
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

    // Igual a `new`, mas soma um erro aleatório em cada número (um "sensor ruim").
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

    // Escreve o que a rede vê em `out` (reaproveita o mesmo espaço a cada frame).
    pub fn observe(&self, g: &Game, out: &mut [f64]) {
        let c = &g.cfg;
        let (p1, p2) = g.upcoming();
        let full = [
            // y = altura, vy = velocidade, dx = distância ao cano, dy = quanto o vão está acima/abaixo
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
