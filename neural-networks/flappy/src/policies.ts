// =============================================================================
// policies.ts — Políticas de referência, que NÃO aprendem nada.
//
// Servem de régua. Se uma regra escrita à mão já resolve o jogo, o trabalho da
// rede é só redescobrir essa regra. É bom saber disso antes de se impressionar
// com ela. E se jogar ao acaso já fizesse muitos pontos, a pontuação da rede
// também significaria pouco.
// =============================================================================
import type { Game } from './game.js';
import { mulberry32 } from './rng.js';
import type { Policy } from './sim.js';

// Nunca bate as asas: cai e morre no chão.
export const neverFlap: Policy = () => false;
// Sempre bate as asas: sobe e morre no teto.
export const alwaysFlap: Policy = () => true;

// Bate as asas ao acaso, com probabilidade p em cada frame.
export function randomFlap(p: number, seed = 7): Policy {
  const rng = mulberry32(seed);
  return () => rng() < p;
}

// "Bata as asas se eu estiver abaixo do centro do vão (+ uma folga `offset`) e
// não estiver subindo rápido demais." São só duas comparações.
//
// A primeira versão usava `vy >= 0` (só bater as asas quando estiver caindo).
// Isso limita a subida a ~4 px/frame, e um vão que pula de baixo para cima
// exige ~7 px/frame. Ela resolveu 0% dos percursos. Ver o experimento 01.
export function heuristic(offset = 20, minVy = -4): Policy {
  return (g: Game) => {
    const [p1] = g.upcoming();
    // Lembre: y cresce para baixo, então `g.y > gapY` significa "estou ABAIXO do vão".
    return g.y > p1.gapY + offset && g.vy >= minVy;
  };
}

// Faz uma política de frame a frame decidir só a cada k frames (e não fazer
// nada nos frames intermediários), igual a como reinforce.ts treina com
// `actionRepeat`. Necessário para avaliar essas redes nas mesmas condições
// em que foram treinadas.
export function withRepeat(inner: Policy, k: number): Policy {
  return (g) => g.frame % k === 0 && inner(g);
}
