// =============================================================================
// game.rs — O jogo estilo Flappy, sem tela e determinístico (port de src/game.ts).
//
// Mesma física, mesma ordem de operações e mesmas coordenadas (y cresce para
// baixo, chão em y = 600). A explicação completa de cada regra está em game.ts.
// =============================================================================

use crate::rng::Rng;

#[derive(Clone, Copy, Debug)]
pub struct GameConfig {
    pub width: f64,
    pub height: f64,
    pub gravity: f64,       // px / frame²
    pub flap_velocity: f64, // px / frame (negativo = para cima); SUBSTITUI vy
    pub max_fall_speed: f64,
    pub pipe_speed: f64,
    pub pipe_width: f64,
    pub pipe_gap: f64,
    pub pipe_spacing: f64,
    pub gap_margin: f64,
    pub bird_x: f64,
    pub bird_radius: f64,
    pub max_frames: u32, // chegar nele = "resolveu" a partida. u32::MAX ~ "infinito"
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
    pub id: u32, // ordem de criação. Em TS a identidade vinha da referência do objeto (07_inspect usa isso).
    pub x: f64,  // borda esquerda
    pub gap_y: f64,
    pub passed: bool,
}

pub struct Game {
    pub cfg: GameConfig,
    pub y: f64,
    pub vy: f64,
    pub frame: u32,
    pub score: u32,
    pub alive: bool,
    pub truncated: bool,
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

    fn spawn_pipe(&mut self, x: f64) {
        let c = &self.cfg;
        let lo = c.gap_margin + c.pipe_gap / 2.0;
        let hi = c.height - c.gap_margin - c.pipe_gap / 2.0;
        let gap_y = lo + self.rng.next_f64() * (hi - lo);
        self.pipes.push(Pipe { id: self.next_id, x, gap_y, passed: false });
        self.next_id += 1;
    }

    fn fill_pipes(&mut self) {
        while self.pipes.last().unwrap().x < self.cfg.width + self.cfg.pipe_spacing {
            let x = self.pipes.last().unwrap().x + self.cfg.pipe_spacing;
            self.spawn_pipe(x);
        }
    }

    pub fn step(&mut self, flap: bool) {
        if !self.alive {
            return;
        }
        let c = self.cfg;

        // 1. Física do pássaro.
        if flap {
            self.vy = c.flap_velocity;
        }
        self.vy = (self.vy + c.gravity).min(c.max_fall_speed);
        self.y += self.vy;

        // 2. O mundo anda para a esquerda. (Vec::remove(0) é O(n), mas n ≈ 3.)
        for p in &mut self.pipes {
            p.x -= c.pipe_speed;
        }
        if self.pipes[0].x + c.pipe_width < 0.0 {
            self.pipes.remove(0);
        }
        self.fill_pipes();

        // 3. Pontuação.
        for p in &mut self.pipes {
            if !p.passed && p.x + c.pipe_width < c.bird_x - c.bird_radius {
                p.passed = true;
                self.score += 1;
            }
        }

        // 4. Fim de jogo.
        self.frame += 1;
        if self.collides() {
            self.alive = false;
        } else if self.frame >= c.max_frames {
            self.alive = false;
            self.truncated = true;
        }
    }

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

    // Os dois próximos canos ainda não ultrapassados. Sem alocar (TS usa filter).
    pub fn upcoming(&self) -> (Pipe, Pipe) {
        let c = &self.cfg;
        let mut ahead = self.pipes.iter().filter(|p| p.x + c.pipe_width > c.bird_x - c.bird_radius);
        let p1 = *ahead.next().expect("sempre há um cano à frente");
        let p2 = *ahead.next().expect("sempre há dois canos à frente");
        (p1, p2)
    }
}
