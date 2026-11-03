// =============================================================================
// nn.ts — Uma rede neural (perceptron multicamadas, MLP) escrita do zero.
//
// ----------------------------------------------------------------------------
// O QUE É UMA REDE NEURAL, DO JEITO MAIS SIMPLES
// ----------------------------------------------------------------------------
// Uma rede neural é só uma FUNÇÃO: recebe uma lista de números (entrada) e
// devolve outra lista de números (saída). O que a torna especial é que o
// comportamento dela é controlado por muitos números ajustáveis, os PARÂMETROS
// (pesos e vieses). "Treinar" a rede = procurar valores de parâmetros que
// façam a função se comportar do jeito que queremos.
//
// NEURÔNIO: a peça básica. Ele faz duas coisas:
//   1. soma ponderada:  z = w1*x1 + w2*x2 + ... + b
//      - x1, x2, ... são as entradas
//      - w1, w2, ... são os PESOS: dizem quanto cada entrada importa e em
//        qual direção (peso negativo = "quanto maior x, menor z")
//      - b é o VIÉS (bias): um deslocamento fixo, "o quanto o neurônio já
//        tende a disparar antes de ver qualquer entrada"
//   2. ativação:  a = act(z)
//      - uma função não linear, como tanh (achata tudo para entre -1 e +1)
//        ou relu (zera os negativos). Sem ela, empilhar camadas seria inútil,
//        porque uma soma de somas ainda é só uma soma (uma função linear).
//
// CAMADA: vários neurônios que olham as MESMAS entradas, cada um com seus
// próprios pesos. A saída de uma camada é a entrada da próxima.
//
// MLP: camadas empilhadas. `sizes = [5, 6, 1]` significa:
//   - 5 entradas (os 5 números de features.ts)
//   - 1 camada "oculta" de 6 neurônios (oculta porque não é entrada nem saída)
//   - 1 neurônio de saída
//
//     entrada      oculta       saída
//       y   ●───┐    ●
//       vy  ●───┼──▶ ●  ──┐
//       dx  ●───┼──▶ ●  ──┼──▶ ●  logit  → bater as asas se > 0
//       dy1 ●───┼──▶ ●  ──┘
//       dy2 ●───┘    ●
//                    ●
//   (cada entrada se liga a CADA neurônio oculto; cada ligação tem um peso)
//
// LOGIT: a saída final aqui é um número qualquer (de -∞ a +∞), sem ativação.
// Para virar uma probabilidade, passa pela sigmoid: p = 1 / (1 + e^-logit).
// logit > 0  <=>  p > 0,5. Aqui a regra é sempre "bater as asas se logit > 0".
//
// ----------------------------------------------------------------------------
// POR QUE OS PARÂMETROS FICAM EM UM ÚNICO ARRAY "ACHATADO"
// ----------------------------------------------------------------------------
// Não usamos tensores nem diferenciação automática; são só laços sobre um
// Float64Array (um array de números de ponto flutuante de 64 bits). Os dois
// métodos de treino deste projeto querem coisas diferentes:
//   - A neuroevolução trata a rede como um GENOMA: um vetor longo de números
//     para copiar, cruzar e mutar. Um array achatado deixa isso trivial.
//   - O gradiente de política precisa de d(saída)/d(cada parâmetro):
//     backward() escreve isso em um segundo array achatado, com exatamente o
//     mesmo layout (a posição k do gradiente corresponde ao parâmetro k).
//
// Layout dos parâmetros: para cada camada l (entrada -> saída), concatenados:
//   [ W (saída x entrada, por linhas: W[o][i] = p[off + o*in + i]) | b (saída) ]
//
//   sizes = [5, 8, 1]  ->  camada0: 8*5 + 8 = 48   camada1: 1*8 + 1 = 9   total 57
//
// A última camada é LINEAR (devolve um logit). Quem chama decide o que o logit
// significa; aqui é sempre "bater as asas se logit > 0", ou seja,
// sigmoid(logit) > 0,5.
// =============================================================================

import { gaussian, type Rng } from './rng.js';

// As duas funções de ativação suportadas:
//   tanh(z): curva em S que vai de -1 a +1. Suave, com tanh(0) = 0.
//   relu(z): max(0, z). Zero para negativos, identidade para positivos.
export type Activation = 'tanh' | 'relu';

export class MLP {
  readonly paramCount: number; // total de pesos + vieses
  private readonly scratch: Float64Array[]; // buffers reaproveitados por predict(): nenhuma alocação de memória por frame

  constructor(
    readonly sizes: number[],
    readonly activation: Activation = 'tanh',
  ) {
    if (sizes.length < 2) throw new Error('need at least input and output sizes');
    // Conta os parâmetros: para cada par de camadas vizinhas,
    // (nº de saídas × nº de entradas) pesos + (nº de saídas) vieses.
    let n = 0;
    for (let l = 0; l < sizes.length - 1; l++) n += sizes[l + 1]! * sizes[l]! + sizes[l + 1]!;
    this.paramCount = n;
    this.scratch = sizes.map((s) => new Float64Array(s));
  }

  // Número de camadas de pesos (= número de "saltos" entre camadas de neurônios).
  get layers(): number {
    return this.sizes.length - 1;
  }

  // Cria um conjunto de parâmetros iniciais ALEATÓRIOS (uma rede "recém-nascida").
  //
  // Pesos ~ N(0, 1/fanIn), ou seja, sorteados de uma normal com desvio padrão
  // 1/√(nº de entradas do neurônio), no estilo da inicialização LeCun/Xavier.
  // Isso mantém as somas ponderadas com variância perto de 1, então a tanh
  // começa na região sensível dela (não saturada). Se os pesos fossem grandes
  // demais, a tanh já começaria travada em ±1 e a rede mal reagiria às entradas.
  //
  // Os vieses começam em 0, exceto (opcionalmente) o viés da saída. Veja
  // reinforce.ts: uma política que começa batendo as asas em 50% dos frames
  // morre no teto.
  init(rng: Rng, outputBias = 0): Float64Array {
    const p = new Float64Array(this.paramCount);
    let off = 0; // posição no array onde a camada atual começa
    for (let l = 0; l < this.layers; l++) {
      const nin = this.sizes[l]!;
      const nout = this.sizes[l + 1]!;
      const std = 1 / Math.sqrt(nin);
      for (let k = 0; k < nout * nin; k++) p[off + k] = gaussian(rng) * std; // pesos
      off += nout * nin;
      if (l === this.layers - 1) for (let o = 0; o < nout; o++) p[off + o] = outputBias; // viés da saída
      off += nout; // pula os vieses (já são 0)
    }
    return p;
  }

  // Aplica a função de ativação.
  private act(z: number): number {
    return this.activation === 'tanh' ? Math.tanh(z) : z > 0 ? z : 0;
  }

  // Derivada da ativação ("quanto a saída muda se z mudar um pouquinho").
  // Ela é escrita em função da SAÍDA da ativação, a = act(z), para não
  // precisarmos guardar z:  tanh' = 1 - a²,  relu' = (a > 0 ? 1 : 0).
  private actDeriv(a: number): number {
    return this.activation === 'tanh' ? 1 - a * a : a > 0 ? 1 : 0;
  }

  // PASSE PARA A FRENTE (forward pass): calcula a saída da rede a partir da
  // entrada, camada por camada, e GUARDA a ativação de cada camada, porque
  // backward() vai precisar delas.
  // acts[0] = entrada, acts[L] = logits de saída.
  forward(params: Float64Array, input: ArrayLike<number>): Float64Array[] {
    const acts: Float64Array[] = [Float64Array.from(input)];
    let off = 0;
    for (let l = 0; l < this.layers; l++) {
      const nin = this.sizes[l]!;
      const nout = this.sizes[l + 1]!;
      const a = acts[l]!;
      const z = new Float64Array(nout);
      for (let o = 0; o < nout; o++) {
        // Para cada neurônio o desta camada: z = viés + Σ peso·entrada
        let s = params[off + nout * nin + o]!; // viés
        for (let i = 0; i < nin; i++) s += params[off + o * nin + i]! * a[i]!;
        // Camadas ocultas passam pela ativação; a última fica linear (logit).
        z[o] = l === this.layers - 1 ? s : this.act(s);
      }
      off += nout * nin + nout;
      acts.push(z);
    }
    return acts;
  }

  // Caminho rápido para o loop do jogo: mesma conta que forward(), mas devolve
  // só a única saída e não aloca memória nenhuma (reusa os buffers `scratch`).
  // É chamado uma vez por pássaro por frame, ou seja, milhões de vezes. Por
  // isso vale a pena ter uma versão otimizada. O teste 00_sanity confirma que
  // as duas versões dão exatamente o mesmo resultado.
  predict(params: Float64Array, input: ArrayLike<number>): number {
    const buf = this.scratch;
    const inp = buf[0]!;
    for (let i = 0; i < inp.length; i++) inp[i] = input[i]!;
    let off = 0;
    for (let l = 0; l < this.layers; l++) {
      const nin = this.sizes[l]!;
      const nout = this.sizes[l + 1]!;
      const a = buf[l]!;
      const z = buf[l + 1]!;
      const last = l === this.layers - 1;
      for (let o = 0; o < nout; o++) {
        let s = params[off + nout * nin + o]!;
        for (let i = 0; i < nin; i++) s += params[off + o * nin + i]! * a[i]!;
        z[o] = last ? s : this.act(s);
      }
      off += nout * nin + nout;
    }
    return buf[this.layers]![0]!;
  }

  // RETROPROPAGAÇÃO (backpropagation, ou "backprop").
  //
  // A pergunta que ela responde: "se eu mexer um pouquinho em CADA parâmetro,
  // quanto a saída (ou o erro L) muda?" Essa lista de sensibilidades é o
  // GRADIENTE. Com ele dá para ajustar todos os pesos de uma vez na direção
  // que melhora o resultado (é isso que reinforce.ts faz).
  //
  // Ela funciona aplicando a regra da cadeia do cálculo de trás para frente:
  // começa na saída e vai voltando camada por camada, reaproveitando as contas.
  //
  // Recebe dL/d(logits) (`dOut`, "quanto o erro muda se a saída mudar") e
  // ACUMULA dL/d(parâmetro) em `grad`. Acumular (+=) em vez de sobrescrever
  // deixa quem chama somar o gradiente de vários exemplos (um "lote", ou batch).
  //
  // Para cada camada, andando para trás, com delta = dL/dz daquela camada:
  //   dL/dW[o][i] = delta[o] * a_prev[i]       (o peso importa na proporção da entrada que ele multiplica)
  //   dL/db[o]    = delta[o]                   (o viés soma direto, então herda o delta inteiro)
  //   delta_prev[i] = (Σ_o W[o][i] * delta[o]) * act'(a_prev[i])   (repassa a "culpa" para a camada anterior)
  backward(params: Float64Array, acts: Float64Array[], dOut: ArrayLike<number>, grad: Float64Array): void {
    let delta = Float64Array.from(dOut);
    let off = this.paramCount; // começamos do FIM do array de parâmetros
    for (let l = this.layers - 1; l >= 0; l--) {
      const nin = this.sizes[l]!;
      const nout = this.sizes[l + 1]!;
      off -= nout * nin + nout;
      const aPrev = acts[l]!;
      // Gradiente dos pesos e vieses desta camada.
      for (let o = 0; o < nout; o++) {
        grad[off + nout * nin + o]! += delta[o]!;
        for (let i = 0; i < nin; i++) grad[off + o * nin + i]! += delta[o]! * aPrev[i]!;
      }
      if (l === 0) break; // não precisamos de d/d(entrada): a entrada não é ajustável
      // Calcula o delta da camada anterior para continuar voltando.
      const prev = new Float64Array(nin);
      for (let i = 0; i < nin; i++) {
        let s = 0;
        for (let o = 0; o < nout; o++) s += params[off + o * nin + i]! * delta[o]!;
        prev[i] = s * this.actDeriv(aPrev[i]!);
      }
      delta = prev;
    }
  }
}

// Sigmoid: transforma qualquer número real em uma probabilidade entre 0 e 1.
// sigmoid(0) = 0,5; números muito positivos -> perto de 1; muito negativos -> perto de 0.
export const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));
