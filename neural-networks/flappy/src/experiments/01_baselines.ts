// =============================================================================
// 01 — Referências (baselines). Qual pontuação não significa nada, qual é
// "fácil" e qual é o teto verdadeiro? Todo resultado aprendido precisa ser
// lido contra estes números.
//
//   npm run baselines                # inclui o oráculo (~1 min)
//   npm run baselines -- --oracle=0  # pula o oráculo
//
// Ideia: se uma rede faz 50 pontos, isso é bom? Depende. Se bater as asas ao
// acaso fizesse 40, não é. Se uma regra de duas linhas fizesse 120, também não.
// =============================================================================
import { argNum, saveOutput } from '../cli.js';
import { beatable } from '../oracle.js';
import { alwaysFlap, heuristic, neverFlap, randomFlap } from '../policies.js';
import { evaluate, fmtEval, TEST_SEEDS } from '../sim.js';

saveOutput(); // copia tudo o que for impresso para results/ (desligue com --save=0)

// Cada linha: nome da política e o resultado dela nas 30 sementes de teste.
// heuristic(offset, minVy) é a regra escrita à mão de policies.ts.
const rows: [string, ReturnType<typeof evaluate>][] = [
  ['never flap', evaluate(neverFlap)],
  ['always flap', evaluate(alwaysFlap)],
  ['random p=0.5', evaluate(randomFlap(0.5))],
  ['random p=0.1', evaluate(randomFlap(0.1))],
  ['heuristic vy>=0 (v1)', evaluate(heuristic(10, 0))],
  ['heuristic off=0 vy>=-4', evaluate(heuristic(0, -4))],
  ['heuristic off=20 vy>=-4', evaluate(heuristic(20, -4))],
  ['heuristic off=20 vy>=-6', evaluate(heuristic(20, -6))],
];
console.log('policy                   test set (30 held-out seeds, max ≈136 pipes)');
for (const [name, e] of rows) console.log(`${name.padEnd(24)} ${fmtEval(e)}`);

// O teto: quantos percursos de teste têm ALGUMA solução?
if (argNum('oracle', 1)) {
  const t = performance.now();
  const n = TEST_SEEDS.filter((s) => beatable(s).beatable).length;
  console.log(`\noracle: ${n}/${TEST_SEEDS.length} test courses are beatable by SOME flap sequence  (${((performance.now() - t) / 1000).toFixed(0)}s, skip with --oracle=0)`);
}
