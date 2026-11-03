// =============================================================================
// 04 — As entradas importam mais que a rede. Mesmo algoritmo genético, mesma
// rede (5-6-1 ou equivalente), mas coisas diferentes que o pássaro "enxerga".
//
//   npm run inputs
//
//   full         y, vy, dx, dy(próximo vão), dy(vão seguinte)   — o padrão
//   minimal      vy, dy(próximo vão)                             — o que um humano usa
//   no-velocity  full sem vy
//   blind        y, vy, dx — nenhuma ideia de onde está o vão
//   raw-pixels   mesma informação de full, SEM normalizar (valores até ~600)
//   +noise(σ)    full com ruído gaussiano de sensor, no treino E no teste
//
// As definições estão em src/features.ts.
// =============================================================================
import { argNum, saveOutput } from '../cli.js';
import { BLIND, FULL, MINIMAL, NO_VELOCITY, RAW, noisy, type Observer } from '../features.js';
import { pct, runMany } from './harness.js';

saveOutput(); // copia tudo o que for impresso para results/ (desligue com --save=0)

const RUNS = argNum('runs', 8);
const GENS = argNum('gens', 150);
const observers: Observer[] = [FULL, MINIMAL, NO_VELOCITY, BLIND, RAW, noisy(FULL, 0.02), noisy(FULL, 0.05), noisy(FULL, 0.1)];

console.log(`${RUNS} runs per row, cap ${GENS} generations\n`);
console.log('inputs                 solved  med gens  test solved  test mean');
for (const obs of observers) {
  const s = runMany({ obs, runs: RUNS, gens: GENS });
  console.log(`${obs.name.padEnd(22)} ${`${s.solved}/${RUNS}`.padStart(6)}  ${String(s.medGens).padStart(8)}  ${pct(s.testSolved[0]!).padStart(11)}  ${s.testMean[0]!.toFixed(1).padStart(9)}`);
}
