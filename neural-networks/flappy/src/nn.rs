// =============================================================================
// nn.rs — A rede neural, feita do zero.
//
// O que é uma rede neural: POC.md, seção 2.
//
// `Mlp` guarda só o FORMATO da rede (ex.: [5, 6, 1] = 5 entradas, 6 neurônios
// no meio, 1 saída). Os números ajustáveis (pesos e vieses) ficam numa lista
// separada, `params`. Assim a mesma rede pode testar vários conjuntos de números.
//
// Ordem dos números em `params`, camada por camada:
//   [ pesos (W[o][i] = params[off + o*nin + i]) | vieses ]
// o = neurônio de saída, i = entrada, nin = quantas entradas a camada tem.
// =============================================================================

use crate::rng::Rng;

pub const MAX_WIDTH: usize = 64; // máximo de neurônios por camada

// A função que "achata" a saída de cada neurônio.
// Tanh: espreme para -1..+1. Relu: negativo vira 0, positivo passa igual.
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

    // Números iniciais: pesos aleatórios pequenos, vieses zero.
    // O viés da saída pode começar diferente (o REINFORCE usa isso).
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

    // Quanto a saída da ativação muda se a entrada mudar um pouco.
    // Calculada a partir da saída `a` (não precisa guardar a entrada).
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

    // Calcula a saída da rede, guardando o valor de cada camada no caminho.
    // acts[0] = entrada, último = saída. O backward() precisa desses valores.
    // Cada neurônio: soma (peso × entrada) + viés, depois a ativação.
    // A última camada não usa ativação: devolve o número "cru" (logit).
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

    // Mesma conta do forward(), mas mais rápida: não guarda nada no caminho.
    // Usada para jogar. O forward() é usado para treinar com gradiente.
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

    // Retropropagação: descobre a "culpa" de cada peso no resultado.
    //
    // Recebe `d_out` = para que lado a saída deveria ir.
    // Anda da última camada para a primeira:
    //   culpa do peso = culpa do neurônio de destino × entrada do peso
    //   culpa da camada anterior = volta pelos mesmos pesos
    // SOMA o resultado em `grad` (não apaga o que já estava lá).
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

// Transforma qualquer número numa chance entre 0 e 1.
pub fn sigmoid(z: f64) -> f64 {
    1.0 / (1.0 + (-z).exp())
}
