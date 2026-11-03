// =============================================================================
// 02 — Neuroevolução: uma execução, com cada geração impressa.
//
//   npm run ga -- --hidden=6 --pop=50 --seed=1 --gens=100
//
// Colunas impressas:
//   gen               número da geração
//   best fit          aptidão do melhor indivíduo (≈ frames sobrevividos)
//   mean fit          aptidão média da população
//   best pipes        canos passados pelo melhor (média das partidas da geração)
//   frames simulated  total acumulado de frames jogados até aqui (o custo)
//   *                 o melhor sobreviveu até o limite em todas as partidas de treino
//
// O que observar:
//   - Geração 0: a melhor aptidão já passa de 0 canos para algumas redes
//     aleatórias. Pesos aleatórios não significam "comportamento aleatório":
//     algumas funções aleatórias de (dy, vy) por acaso já são controladores razoáveis.
//   - "melhor no treino" vs "teste" no final: o melhor de 50 em 2 percursos é
//     um número otimista ("maldição do vencedor": quem ganhou provavelmente
//     teve um pouco de sorte). Só o teste com sementes reservadas é honesto.
//
// Salva o campeão em out/champion.json, para o 07_inspect.
// =============================================================================
import { mkdirSync, writeFileSync } from 'node:fs';
import { argNum, saveOutput } from '../cli.js';
import { FULL } from '../features.js';
import { evolve } from '../neuroevolution.js';
import { MLP } from '../nn.js';
import { evaluate, fmtEval, netPolicy } from '../sim.js';

saveOutput(); // copia tudo o que for impresso para results/ (desligue com --save=0)

// Arquitetura da rede: 5 entradas -> `hidden` neurônios ocultos -> 1 saída.
// Com --hidden=0, não há camada oculta (a saída liga direto nas entradas).
const hidden = argNum('hidden', 6);
const net = new MLP(hidden > 0 ? [FULL.size, hidden, 1] : [FULL.size, 1]);
console.log(`network ${net.sizes.join('-')}  (${net.paramCount} params)\n`);
console.log('gen   best fit   mean fit   best pipes   frames simulated');

const t = performance.now();
const r = evolve({
  net,
  obs: FULL,
  seed: argNum('seed', 1),
  ga: { popSize: argNum('pop', 50), generations: argNum('gens', 100) },
  onGen: (s) =>
    console.log(
      `${String(s.gen).padStart(3)}  ${s.best.toFixed(0).padStart(9)}  ${s.mean.toFixed(0).padStart(9)}  ${s.bestScore.toFixed(1).padStart(11)}${s.bestSolved ? '*' : ' '}  ${(s.framesUsed / 1e6).toFixed(2).padStart(10)}M`,
    ),
});
const secs = (performance.now() - t) / 1000;
console.log(`\n* = champion hit the frame cap on every training course`);
console.log(`first solved at gen ${r.solvedAtGen ?? 'never'}, ${(r.framesUsed / 1e6).toFixed(1)}M frames, ${secs.toFixed(1)}s (${(r.framesUsed / secs / 1e6).toFixed(1)}M frames/s)`);
// A medida que importa: o campeão em 30 percursos que ele nunca viu.
console.log(`champion on held-out test: ${fmtEval(evaluate(netPolicy(net, r.champion, FULL)))}`);

mkdirSync('out', { recursive: true });
writeFileSync('out/champion.json', JSON.stringify({ sizes: net.sizes, observer: FULL.name, params: [...r.champion] }));
console.log('saved out/champion.json');
