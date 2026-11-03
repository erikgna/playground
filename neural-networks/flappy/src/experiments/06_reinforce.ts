// =============================================================================
// 06 — Gradiente de política (REINFORCE) na mesma rede e no mesmo jogo,
// comparado com o algoritmo genético.
//
//   npm run reinforce                              # configuração padrão, curva impressa
//   npm run reinforce -- --initBias=0              # p(bater)=0,5 no início
//   npm run reinforce -- --repeat=1                # decide a cada frame
//   npm run reinforce -- --compare=1               # todas as variantes, tabela resumo
//
// Colunas impressas:
//   update        número do ajuste de pesos
//   stoch         média de canos da política SORTEADA durante o treino
//   p(flap)       probabilidade média de bater as asas
//   frames        total acumulado de frames simulados
//   greedy test   política "gulosa" (bate se p > 0,5, sem sorteio) nos
//                 percursos de teste
//
// "stoch" e "greedy test" são diferentes: a política sorteada explora (e às
// vezes morre por isso); a gulosa é a que você usaria de verdade.
// =============================================================================
import { argNum, saveOutput } from '../cli.js';
import { FULL } from '../features.js';
import { MLP } from '../nn.js';
import { withRepeat } from '../policies.js';
import { DEFAULT_PG, trainReinforce, type PGConfig } from '../reinforce.js';
import { evaluate, fmtEval, netPolicy, type EvalSummary } from '../sim.js';

saveOutput(); // copia tudo o que for impresso para results/ (desligue com --save=0)

const hidden = argNum('hidden', 6);
const net = new MLP([FULL.size, hidden, 1]);

// Uma execução completa de treino. A cada `every` ajustes, avalia a política
// gulosa no conjunto de teste e anota quando ela chegou a 80% pela primeira vez.
function run(pg: Partial<PGConfig>, seed: number, log: boolean): { finalTest: EvalSummary; framesUsed: number; firstSolvedFrames: number | null } {
  const cfg = { ...DEFAULT_PG, ...pg };
  const every = argNum('every', 25);
  let firstSolvedFrames: number | null = null;
  // Avalia nas mesmas condições do treino (decidindo a cada actionRepeat frames).
  const greedy = (p: Float64Array) => withRepeat(netPolicy(net, p, FULL), cfg.actionRepeat);
  const r = trainReinforce({
    net,
    obs: FULL,
    pg,
    seed,
    onUpdate: (s, params) => {
      if ((s.update + 1) % every !== 0) return;
      const e = evaluate(greedy(params));
      if (firstSolvedFrames === null && e.solvedFrac >= 0.8) firstSolvedFrames = s.framesUsed;
      if (log)
        console.log(
          `${String(s.update + 1).padStart(6)}  ${s.meanScore.toFixed(1).padStart(6)}  ${s.meanP.toFixed(3).padStart(7)}  ${(s.framesUsed / 1e6).toFixed(2).padStart(8)}M   ${fmtEval(e)}`,
        );
    },
  });
  return { finalTest: evaluate(greedy(r.params)), framesUsed: r.framesUsed, firstSolvedFrames };
}

if (!argNum('compare', 0)) {
  // Modo 1: uma execução, com a configuração ajustável por argumentos.
  const pg: Partial<PGConfig> = {
    lr: argNum('lr', DEFAULT_PG.lr),
    gamma: argNum('gamma', DEFAULT_PG.gamma),
    actionRepeat: argNum('repeat', DEFAULT_PG.actionRepeat),
    initBias: argNum('initBias', DEFAULT_PG.initBias),
    updates: argNum('updates', DEFAULT_PG.updates),
    batchEpisodes: argNum('batch', DEFAULT_PG.batchEpisodes),
  };
  console.log('config', { ...DEFAULT_PG, ...pg }, '\n');
  console.log('update   stoch   p(flap)    frames   greedy test');
  const t = performance.now();
  const r = run(pg, argNum('seed', 1), true);
  console.log(`\n${((performance.now() - t) / 1000).toFixed(0)}s. final greedy: ${fmtEval(r.finalTest)}`);
} else {
  // Modo 2 (--compare=1): várias variantes, --runs execuções cada, tabela resumo.
  const RUNS = argNum('runs', 4);
  const variants: [string, Partial<PGConfig>][] = [
    ['default (bias -2, repeat 3, γ .97)', {}],
    ['initBias 0 (p=0.5 at start)', { initBias: 0 }],
    ['repeat 1 (decide every frame)', { actionRepeat: 1 }],
    ['repeat 1, γ 0.99', { actionRepeat: 1, gamma: 0.99 }],
    ['γ 0.8 (short horizon)', { gamma: 0.8 }],
    ['lr 0.001', { lr: 0.001 }],
    ['lr 0.05', { lr: 0.05 }],
  ];
  console.log(`${RUNS} runs per row, ${DEFAULT_PG.updates} updates each\n`);
  console.log('variant                              final test solved (per run)     frames to ≥80% (per run)');
  for (const [name, pg] of variants) {
    const rs = Array.from({ length: RUNS }, (_, i) => run(pg, 100 + i, false));
    console.log(
      `${name.padEnd(36)} ${rs.map((r) => `${(r.finalTest.solvedFrac * 100).toFixed(0)}%`.padStart(5)).join(' ').padEnd(30)}  ${rs.map((r) => (r.firstSolvedFrames === null ? '   -' : `${(r.firstSolvedFrames / 1e6).toFixed(1)}M`.padStart(5))).join(' ')}`,
    );
  }
}
