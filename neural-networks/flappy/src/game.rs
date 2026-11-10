// =============================================================================
// game.rs — O jogo, sem tela.
//
// Sem tela e sem relógio: roda milhões de frames por segundo.
// Atenção: y cresce PARA BAIXO (y = 0 é o teto, y = 600 é o chão).
// A posição dos canos depende só da semente, nunca do pássaro.
// =============================================================================

use crate::rng::Rng;

#[derive(Clone, Copy, Debug)]
pub struct GameConfig {
    pub width: f64,
    pub height: f64,
    pub gravity: f64,        // quanto a velocidade aumenta (para baixo) a cada frame
    pub flap_velocity: f64,  // velocidade logo após bater as asas (negativo = para cima)
    pub max_fall_speed: f64, // velocidade máxima de queda
    pub pipe_speed: f64,     // quantos px os canos andam por frame
    pub pipe_width: f64,
    pub pipe_gap: f64,       // altura do buraco do cano
    pub pipe_spacing: f64,   // distância entre um cano e o próximo
    pub gap_margin: f64,     // o buraco nunca fica a menos disso do teto/chão
    pub bird_x: f64,         // o pássaro fica sempre nesta posição horizontal
    pub bird_radius: f64,
    pub max_frames: u32,     // sobreviver até aqui = "resolveu" a partida
}

pub const DEFAULT_GAME: GameConfig = GameConfig {
    width: 400.0,
    height: 600.0,
    gravity: 0.5,
    flap_velocity: -8.0,
    max_fall_speed: 12.0,
    pipe_speed: 3.0,
    pipe_width: 60.0,
    pipe_gap: 150.0,
    pipe_spacing: 220.0,
    gap_margin: 60.0,
    bird_x: 80.0,
    bird_radius: 12.0,
    max_frames: 10_000, // ~136 canos
};

#[derive(Clone, Copy, Debug)]
pub struct Pipe {
    pub id: u32,      // número do cano (0, 1, 2...), para saber quando um foi trocado pelo próximo
    pub x: f64,       // borda esquerda do cano
    pub gap_y: f64,   // altura do centro do buraco
    pub passed: bool, // o pássaro já passou por ele?
}

pub struct Game {
    pub cfg: GameConfig,
    pub y: f64,
    pub vy: f64,
    pub frame: u32,
    pub score: u32,
    pub alive: bool,
    pub truncated: bool, // true = acabou por chegar no limite de frames (venceu), não por bater
    pub pipes: Vec<Pipe>,
    rng: Rng,
    next_id: u32,
}

impl Game {
    pub fn new(cfg: GameConfig, seed: u32) -> Self {
        let mut g = Game {
            cfg,
            y: cfg.height / 2.0,
            vy: 0.0,
            frame: 0,
            score: 0,
            alive: true,
            truncated: false,
            pipes: Vec::with_capacity(4),
            rng: Rng::new(seed),
            next_id: 0,
        };
        g.spawn_pipe(cfg.width);
        g.fill_pipes();
        g
    }

    // Cria um cano com o buraco numa altura sorteada.
    fn spawn_pipe(&mut self, x: f64) {
        let c = &self.cfg;
        let lo = c.gap_margin + c.pipe_gap / 2.0;
        let hi = c.height - c.gap_margin - c.pipe_gap / 2.0;
        let gap_y = lo + self.rng.next_f64() * (hi - lo);
        self.pipes.push(Pipe { id: self.next_id, x, gap_y, passed: false });
        self.next_id += 1;
    }

    // Garante que sempre há canos suficientes chegando pela direita.
    fn fill_pipes(&mut self) {
        while self.pipes.last().unwrap().x < self.cfg.width + self.cfg.pipe_spacing {
            let x = self.pipes.last().unwrap().x + self.cfg.pipe_spacing;
            self.spawn_pipe(x);
        }
    }

    // Avança o jogo um frame. `flap` = bater as asas neste frame?
    pub fn step(&mut self, flap: bool) {
        if !self.alive {
            return;
        }
        let c = self.cfg;

        // 1. Pássaro: bater as asas troca a velocidade; a gravidade puxa para baixo.
        if flap {
            self.vy = c.flap_velocity;
        }
        self.vy = (self.vy + c.gravity).min(c.max_fall_speed);
        self.y += self.vy;

        // 2. Os canos andam para a esquerda. O que saiu da tela é apagado.
        for p in &mut self.pipes {
            p.x -= c.pipe_speed;
        }
        if self.pipes[0].x + c.pipe_width < 0.0 {
            self.pipes.remove(0);
        }
        self.fill_pipes();

        // 3. Ganha 1 ponto por cano que ficou para trás.
        for p in &mut self.pipes {
            if !p.passed && p.x + c.pipe_width < c.bird_x - c.bird_radius {
                p.passed = true;
                self.score += 1;
            }
        }

        // 4. Bateu? Morreu. Chegou no limite? Venceu.
        self.frame += 1;
        if self.collides() {
            self.alive = false;
        } else if self.frame >= c.max_frames {
            self.alive = false;
            self.truncated = true;
        }
    }

    // O pássaro (um círculo) encosta no teto, no chão ou em algum cano?
    pub fn collides(&self) -> bool {
        let c = &self.cfg;
        let r = c.bird_radius;
        if self.y - r < 0.0 || self.y + r > c.height {
            return true;
        }
        for p in &self.pipes {
            let overlap_x = c.bird_x + r > p.x && c.bird_x - r < p.x + c.pipe_width;
            if !overlap_x {
                continue;
            }
            if self.y - r < p.gap_y - c.pipe_gap / 2.0 || self.y + r > p.gap_y + c.pipe_gap / 2.0 {
                return true;
            }
        }
        false
    }

    // Os dois próximos canos que o pássaro ainda vai enfrentar.
    pub fn upcoming(&self) -> (Pipe, Pipe) {
        let c = &self.cfg;
        let mut ahead = self.pipes.iter().filter(|p| p.x + c.pipe_width > c.bird_x - c.bird_radius);
        let p1 = *ahead.next().expect("sempre há um cano à frente");
        let p2 = *ahead.next().expect("sempre há dois canos à frente");
        (p1, p2)
    }
}
