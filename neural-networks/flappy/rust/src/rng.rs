// =============================================================================
// rng.rs — Aleatoriedade com semente (port de src/rng.ts).
//
// Mesmo algoritmo (mulberry32), bit a bit: a mesma semente gera exatamente a
// mesma sequência que a versão TypeScript. É isso que permite comparar as duas
// implementações número a número.
//
// Diferença de forma: em TS um Rng é uma closure; aqui é uma struct com o
// estado (`a`) exposto. Ela é `Copy`, então dá para guardá-la dentro de uma
// `Cell` quando um observador precisa de ruído com estado (ver features.rs).
// =============================================================================

#[derive(Clone, Copy, Debug)]
pub struct Rng {
    a: u32,
}

impl Rng {
    pub fn new(seed: u32) -> Self {
        Rng { a: seed }
    }

    // Uniforme em [0, 1). Em JS os inteiros de 32 bits "dão a volta" por causa
    // de `>>> 0` e `Math.imul`; em Rust isso é explícito: wrapping_add/mul.
    pub fn next_f64(&mut self) -> f64 {
        self.a = self.a.wrapping_add(0x6d2b79f5);
        let mut t = self.a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        (t ^ (t >> 14)) as f64 / 4294967296.0
    }

    // Box-Muller: dois uniformes -> uma normal padrão N(0, 1).
    pub fn gaussian(&mut self) -> f64 {
        let mut u = 0.0;
        while u == 0.0 {
            u = self.next_f64();
        }
        let v = self.next_f64();
        (-2.0 * u.ln()).sqrt() * (2.0 * std::f64::consts::PI * v).cos()
    }

    // Inteiro de 31 bits, para derivar novas sementes.
    pub fn rand_int(&mut self) -> u32 {
        (self.next_f64() * 0x7fffffff as f64).floor() as u32
    }
}
