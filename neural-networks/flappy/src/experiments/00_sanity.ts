// =============================================================================
// 00 — Testar o equipamento do laboratório antes de fazer experimentos com ele.
//
//   npm run sanity
//
// Se qualquer uma destas checagens falhar, nenhum número dos outros
// experimentos é confiável.
//
//  1. Checagem de gradiente: MLP.backward() é mesmo a derivada de forward()?
//     Comparamos com diferenças finitas centrais: (f(θ+h) - f(θ-h)) / 2h.
//     Em português: mexemos um parâmetro um tiquinho para cima e para baixo,
//     medimos quanto a saída mudou e comparamos com o que backward() calculou.
//     Um erro aqui faria o REINFORCE "meio que aprender", o pior tipo de bug,
//     porque nada quebra de forma visível.
//  2. Determinismo: mesma semente -> jogo idêntico, execução do algoritmo
//     genético idêntica.
//  3. Caminho rápido == caminho lento: predict() precisa dar o mesmo que forward().
//  4. O oráculo funciona: diz "sim" para um percurso normal e "não" para um
//     impossível.
// =============================================================================
import { DEFAULT_GAME, Game } from '../game.js';
import { MLP } from '../nn.js';
import { FULL } from '../features.js';
import { evolve } from '../neuroevolution.js';
import { gaussian, mulberry32 } from '../rng.js';
import { beatable } from '../oracle.js';
import { saveOutput } from '../cli.js';

saveOutput(); // copia tudo o que for impresso para results/ (desligue com --save=0)

let failures = 0;
// Imprime PASS/FAIL e conta as falhas.
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failures++;
};

// --- 1. checagem de gradiente -----------------------------------------------
for (const activation of ['tanh', 'relu'] as const) {
  const rng = mulberry32(123);
  const net = new MLP([5, 7, 4, 1], activation); // rede maior que a usada no jogo, para testar várias camadas
  const p = net.init(rng);
  const x = Array.from({ length: 5 }, () => gaussian(rng)); // uma entrada aleatória qualquer
  const f = (q: Float64Array) => net.forward(q, x)[net.layers]![0]!; // saída da rede com parâmetros q

  // Gradiente "analítico", calculado pela retropropagação.
  const grad = new Float64Array(net.paramCount);
  net.backward(p, net.forward(p, x), [1], grad);

  // Gradiente "numérico", medido parâmetro por parâmetro. Guardamos o pior erro relativo.
  let worst = 0;
  const h = 1e-5;
  for (let k = 0; k < p.length; k++) {
    const plus = Float64Array.from(p);
    const minus = Float64Array.from(p);
    plus[k]! += h;
    minus[k]! -= h;
    const num = (f(plus) - f(minus)) / (2 * h);
    const rel = Math.abs(num - grad[k]!) / Math.max(1e-8, Math.abs(num) + Math.abs(grad[k]!));
    worst = Math.max(worst, rel);
  }
  // A relu tem "quinas" (em 0 ela muda de inclinação de repente); uma diferença
  // finita que cruze o 0 pode discordar. 1e-4 é tolerante o bastante.
  check(`gradcheck ${activation} (${net.paramCount} params)`, worst < 1e-4, `worst relative error ${worst.toExponential(2)}`);
}

// --- 2. determinismo ----------------------------------------------------------
const a = new Game(DEFAULT_GAME, 99);
const b = new Game(DEFAULT_GAME, 99);
check('same seed -> same pipes', a.pipes.every((p, i) => p.gapY === b.pipes[i]!.gapY));
const c = new Game(DEFAULT_GAME, 100);
check('different seed -> different pipes', a.pipes[0]!.gapY !== c.pipes[0]!.gapY);

const net = new MLP([FULL.size, 6, 1]);
const r1 = evolve({ net, obs: FULL, seed: 5, ga: { generations: 5 } });
const r2 = evolve({ net, obs: FULL, seed: 5, ga: { generations: 5 } });
check('same seed -> identical GA run', r1.history.every((h, i) => h.best === r2.history[i]!.best));

// --- 3. predict == forward ------------------------------------------------------
{
  const rng = mulberry32(3);
  const p = net.init(rng);
  let maxDiff = 0;
  for (let i = 0; i < 1000; i++) {
    const x = Array.from({ length: FULL.size }, () => gaussian(rng));
    maxDiff = Math.max(maxDiff, Math.abs(net.predict(p, x) - net.forward(p, x)[net.layers]![0]!));
  }
  check('predict() matches forward()', maxDiff === 0, `max diff ${maxDiff}`);
}

// --- 4. o jogo tem solução ----------------------------------------------------
// A primeira versão desta checagem era "uma regra escrita à mão sobrevive à
// semente 1". Ela falhou, e o erro estava na regra, não no jogo. O oráculo
// responde exatamente a pergunta que importa.
const o = beatable(1);
check('oracle: seed 1 is beatable', o.beatable, `peak reachable states ${o.peakStates}`);
// E o oráculo também sabe dizer "não": encolhemos o vão para menos que o tamanho do pássaro.
const imp = beatable(1, { ...DEFAULT_GAME, pipeGap: 20, maxFrames: 500 });
check('oracle: 20px gap is impossible', !imp.beatable, `no surviving state after frame ${imp.diesAtFrame}`);

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1); // código de saída 1 = falhou (útil em automações)
