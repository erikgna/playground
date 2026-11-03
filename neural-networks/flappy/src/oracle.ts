// =============================================================================
// oracle.ts — Este percurso tem solução, PARA ALGUÉM?
//
// O PROBLEMA: quando uma política morre, duas coisas muito diferentes podem
// estar erradas: a política é ruim, ou o percurso é impossível (por exemplo,
// um vão lá embaixo seguido de um vão lá em cima, perto demais para dar tempo
// de subir). Sem separar essas duas causas, "resolveu 80%" não quer dizer nada.
//
// O "ORÁCULO" é um jogador perfeito: ele testa TODAS as sequências possíveis de
// decisões ao mesmo tempo. Se nenhuma sobrevive, o percurso é impossível.
//
// O TRUQUE QUE TORNA ISSO VIÁVEL: testar todas as sequências seria 2^10000
// possibilidades. Mas, com gravidade 0,5 e batida de asas -8, vy é sempre um
// múltiplo de 0,5, e y também é (começa em 300 e só soma vy). Então o estado do
// pássaro (y, vy) é DISCRETO: só existe um número finito de estados possíveis
// (~49 mil). E os canos não dependem do pássaro. Assim, em vez de seguir
// sequências, seguimos o CONJUNTO de todos os estados alcançáveis, frame a
// frame (busca em largura, sem repetições), descartando os estados que batem.
// Muitas sequências diferentes caem no mesmo estado, e só precisamos guardá-lo
// uma vez.
//
// Se o conjunto ficar vazio em algum momento, nenhuma sequência de batidas de
// asa sobrevive. A resposta é exata: sem amostragem e sem heurísticas.
//
// Esta é a parte de "construir uma versão pequena da coisa": o oráculo é o
// jogador ótimo, e ele mostra que a rede aprende uma aproximação REATIVA dele
// (reativa = decide só pelo que vê agora, sem planejar adiante).
// =============================================================================
import { DEFAULT_GAME, Game, type GameConfig } from './game.js';

// Notas de implementação. A primeira versão usava um Map<chave, estado> e
// chamava Game.collides() para cada estado: 2,3 ms/frame, 12 minutos para 30
// sementes. Duas mudanças a deixaram ~10x mais rápida:
//   - A colisão em um dado frame depende só de y, então calculamos o intervalo
//     permitido [lo, hi] uma vez por frame, e não uma vez por estado.
//   - Os estados ficam em um mapa de bits achatado, indexado por (y/q, vy/q):
//     ~49 mil células, sem cálculo de hash.
export function beatable(seed: number, cfg: GameConfig = DEFAULT_GAME): { beatable: boolean; diesAtFrame: number; peakStates: number } {
  // Usamos um Game normal só como gerador de canos (o pássaro dele é ignorado).
  const course = new Game({ ...cfg, maxFrames: Infinity }, seed);
  const r = cfg.birdRadius;
  // Quantum (o "passo" da grade): toda velocidade é flapVelocity + k*gravity
  // ou maxFallSpeed, e y começa em height/2. Se todos esses valores forem
  // múltiplos inteiros de q = gravity, a grade é exata. Caso contrário,
  // recusamos em vez de aproximar sem avisar.
  const q = cfg.gravity;
  const onGrid = (x: number) => Math.abs(x / q - Math.round(x / q)) < 1e-9;
  if (![cfg.flapVelocity, cfg.maxFallSpeed, cfg.height / 2].every(onGrid)) throw new Error(`oracle: config not on a ${q} grid`);
  // Tamanho da grade: NY posições possíveis de y × NV velocidades possíveis.
  const vMin = cfg.flapVelocity + cfg.gravity; // a menor vy possível (logo depois de bater as asas)
  const NY = Math.round(cfg.height / q) + 1;
  const NV = Math.round((cfg.maxFallSpeed - vMin) / q) + 1;
  const yi = (y: number) => Math.round(y / q); // y -> índice da linha
  const vi = (v: number) => Math.round((v - vMin) / q); // vy -> índice da coluna
  // Dois mapas de bits: estados alcançáveis AGORA e no PRÓXIMO frame.
  // 1 = "dá para estar neste (y, vy) neste frame", 0 = "não dá".
  let cur = new Uint8Array(NY * NV);
  let nxt = new Uint8Array(NY * NV);
  cur[yi(course.y) * NV + vi(0)] = 1; // estado inicial: meio da tela, parado
  let peak = 1;

  for (let f = 0; f < cfg.maxFrames; f++) {
    // Avança os canos um frame. O pássaro do `course` é mantido vivo e parado
    // à força, porque só queremos o gerador de canos funcionando.
    course.step(false);
    course.alive = true;
    course.y = cfg.height / 2;
    course.vy = 0;

    // Intervalo de y permitido neste frame (espelha Game.collides()).
    let lo = r;
    let hi = cfg.height - r;
    for (const p of course.pipes) {
      if (cfg.birdX + r > p.x && cfg.birdX - r < p.x + cfg.pipeWidth) {
        lo = Math.max(lo, p.gapY - cfg.pipeGap / 2 + r);
        hi = Math.min(hi, p.gapY + cfg.pipeGap / 2 - r);
      }
    }

    // Para cada estado alcançável, testa as duas ações (bater ou não) e marca
    // os estados resultantes que não colidem.
    nxt.fill(0);
    let count = 0;
    for (let iy = 0; iy < NY; iy++) {
      const row = iy * NV;
      for (let iv = 0; iv < NV; iv++) {
        if (!cur[row + iv]) continue;
        const y = iy * q;
        const vy = iv * q + vMin;
        for (let a = 0; a < 2; a++) {
          // a = 1: bateu as asas; a = 0: não bateu. Mesma física de Game.step().
          const v = Math.min((a ? cfg.flapVelocity : vy) + cfg.gravity, cfg.maxFallSpeed);
          const ny = y + v;
          if (ny < lo || ny > hi) continue; // bateu: descarta
          const k = yi(ny) * NV + vi(v);
          if (!nxt[k]) {
            nxt[k] = 1;
            count++;
          }
        }
      }
    }
    if (count === 0) return { beatable: false, diesAtFrame: f, peakStates: peak };
    peak = Math.max(peak, count);
    [cur, nxt] = [nxt, cur]; // o "próximo" vira o "atual" (troca os buffers sem alocar)
  }
  return { beatable: true, diesAtFrame: cfg.maxFrames, peakStates: peak };
}
