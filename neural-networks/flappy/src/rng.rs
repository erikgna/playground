// =============================================================================
// rng.rs — Sorteios "repetíveis".
//
// Começa de um número (a SEMENTE) e gera uma sequência que parece aleatória.
// Mesma semente = mesma sequência, sempre. Assim qualquer experimento pode
// ser repetido e dá exatamente o mesmo resultado.
//
// O algoritmo é o mulberry32: só embaralha bits. Não precisa entender a conta.
// =============================================================================

#[derive(Clone, Copy, Debug)]
pub struct Rng {
    a: u32,
}

impl Rng {
    pub fn new(seed: u32) -> Self {
        Rng { a: seed }
    }

    // Número entre 0 e 1, todos com a mesma chance.
    // (wrapping_* = deixa o número "dar a volta" em vez de dar erro de estouro.)
    pub fn next_f64(&mut self) -> f64 {
        self.a = self.a.wrapping_add(0x6d2b79f5);
        let mut t = self.a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        (t ^ (t >> 14)) as f64 / 4294967296.0
    }

    // Número "em forma de sino": quase sempre perto de 0, às vezes longe.
    // Usado para mutações pequenas e pesos iniciais. (Fórmula de Box-Muller.)
    pub fn gaussian(&mut self) -> f64 {
        let mut u = 0.0;
        while u == 0.0 {
            u = self.next_f64();
        }
        let v = self.next_f64();
        (-2.0 * u.ln()).sqrt() * (2.0 * std::f64::consts::PI * v).cos()
    }

    // Número inteiro grande, usado como semente de um novo percurso.
    pub fn rand_int(&mut self) -> u32 {
        (self.next_f64() * 0x7fffffff as f64).floor() as u32
    }
}
