// =============================================================================
// nn.rs — MLP escrito do zero (port de src/nn.ts).
//
// O mesmo layout achatado de parâmetros, camada por camada:
//   [ W (saída x entrada, por linhas: W[o][i] = p[off + o*nin + i]) | b (saída) ]
// e a mesma ordem das somas, para dar resultados idênticos aos do TS.
// A explicação didática (neurônio, camada, logit, backprop) está em nn.ts.
//
// Diferença de forma: em TS predict() reaproveita buffers guardados no objeto
// (`scratch`), o que exige que o objeto seja mutável. Aqui predict() usa dois
// arrays na pilha (stack) de tamanho fixo, então `&self` basta e a rede pode
// ser compartilhada livremente. Custo: camadas limitadas a MAX_WIDTH neurônios.
// =============================================================================

use crate::rng::Rng;

pub const MAX_WIDTH: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Activation {
    Tanh,
    Relu,
}

#[derive(Clone, Debug)]
pub struct Mlp {
    pub sizes: Vec<usize>,
    pub activation: Activation,
    pub param_count: usize,
}

impl Mlp {
    pub fn new(sizes: &[usize]) -> Self {
        Self::with_activation(sizes, Activation::Tanh)
    }

    pub fn with_activation(sizes: &[usize], activation: Activation) -> Self {
        assert!(sizes.len() >= 2, "need at least input and output sizes");
        assert!(sizes.iter().all(|&s| s <= MAX_WIDTH), "layer wider than MAX_WIDTH ({MAX_WIDTH})");
        let param_count = sizes.windows(2).map(|w| w[1] * w[0] + w[1]).sum();
        Mlp { sizes: sizes.to_vec(), activation, param_count }
    }

    pub fn layers(&self) -> usize {
        self.sizes.len() - 1
    }

    // Pesos ~ N(0, 1/fanIn); vieses 0, exceto o da saída (= output_bias).
    pub fn init(&self, rng: &mut Rng, output_bias: f64) -> Vec<f64> {
        let mut p = vec![0.0; self.param_count];
        let mut off = 0;
        for l in 0..self.layers() {
            let nin = self.sizes[l];
            let nout = self.sizes[l + 1];
            let std = 1.0 / (nin as f64).sqrt();
            for k in 0..nout * nin {
                p[off + k] = rng.gaussian() * std;
            }
            off += nout * nin;
            if l == self.layers() - 1 {
                for o in 0..nout {
                    p[off + o] = output_bias;
                }
            }
            off += nout;
        }
        p
    }

    #[inline]
    fn act(&self, z: f64) -> f64 {
        match self.activation {
            Activation::Tanh => z.tanh(),
            Activation::Relu => {
                if z > 0.0 {
                    z
                } else {
                    0.0
                }
            }
        }
    }

    // Derivada escrita em função da SAÍDA a = act(z).
    #[inline]
    fn act_deriv(&self, a: f64) -> f64 {
        match self.activation {
            Activation::Tanh => 1.0 - a * a,
            Activation::Relu => {
                if a > 0.0 {
                    1.0
                } else {
                    0.0
                }
            }
        }
    }

    // Passe para a frente guardando todas as ativações: acts[0] = entrada,
    // acts[L] = logits. backward() precisa delas.
    pub fn forward(&self, params: &[f64], input: &[f64]) -> Vec<Vec<f64>> {
        let mut acts: Vec<Vec<f64>> = Vec::with_capacity(self.sizes.len());
        acts.push(input.to_vec());
        let mut off = 0;
        for l in 0..self.layers() {
            let nin = self.sizes[l];
            let nout = self.sizes[l + 1];
            let last = l == self.layers() - 1;
            let a = &acts[l];
            let mut z = vec![0.0; nout];
            for o in 0..nout {
                let mut s = params[off + nout * nin + o];
                for i in 0..nin {
                    s += params[off + o * nin + i] * a[i];
                }
                z[o] = if last { s } else { self.act(s) };
            }
            off += nout * nin + nout;
            acts.push(z);
        }
        acts
    }

    // Caminho rápido: mesma conta de forward(), sem alocar nada.
    pub fn predict(&self, params: &[f64], input: &[f64]) -> f64 {
        let mut a = [0.0f64; MAX_WIDTH];
        let mut z = [0.0f64; MAX_WIDTH];
        a[..input.len()].copy_from_slice(input);
        let mut off = 0;
        for l in 0..self.layers() {
            let nin = self.sizes[l];
            let nout = self.sizes[l + 1];
            let last = l == self.layers() - 1;
            for o in 0..nout {
                let mut s = params[off + nout * nin + o];
                for i in 0..nin {
                    s += params[off + o * nin + i] * a[i];
                }
                z[o] = if last { s } else { self.act(s) };
            }
            off += nout * nin + nout;
            std::mem::swap(&mut a, &mut z); // a saída desta camada é a entrada da próxima
        }
        a[0]
    }

    // Retropropagação: recebe dL/d(logits) e ACUMULA dL/d(parâmetro) em `grad`.
    pub fn backward(&self, params: &[f64], acts: &[Vec<f64>], d_out: &[f64], grad: &mut [f64]) {
        let mut delta = d_out.to_vec();
        let mut off = self.param_count;
        for l in (0..self.layers()).rev() {
            let nin = self.sizes[l];
            let nout = self.sizes[l + 1];
            off -= nout * nin + nout;
            let a_prev = &acts[l];
            for o in 0..nout {
                grad[off + nout * nin + o] += delta[o];
                for i in 0..nin {
                    grad[off + o * nin + i] += delta[o] * a_prev[i];
                }
            }
            if l == 0 {
                break;
            }
            let mut prev = vec![0.0; nin];
            for i in 0..nin {
                let mut s = 0.0;
                for o in 0..nout {
                    s += params[off + o * nin + i] * delta[o];
                }
                prev[i] = s * self.act_deriv(a_prev[i]);
            }
            delta = prev;
        }
    }
}

pub fn sigmoid(z: f64) -> f64 {
    1.0 / (1.0 + (-z).exp())
}
