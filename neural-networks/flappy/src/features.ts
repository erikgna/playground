// =============================================================================
// features.ts — O que a rede neural "enxerga".
//
// A rede nunca vê a imagem do jogo (pixels). Ela recebe só alguns números que
// NÓS escolhemos, chamados de "features" (características) ou "observações".
// Um Observer é a função que transforma o estado do jogo nessa lista de números.
//
// Essa escolha importa mais que o tamanho da rede (ver experimento 04). Com os
// números errados, ou com os números certos na escala errada, nenhuma
// quantidade de treino resolve.
//
// NORMALIZAÇÃO: dividimos cada valor por algo como a altura da tela, para que
// todos fiquem mais ou menos entre -1 e +1. Redes neurais funcionam melhor
// assim, porque a função de ativação tanh (ver nn.ts) só é "sensível" perto
// de 0. Com entradas muito grandes, ela fica sempre em -1 ou +1, a chamada
// "saturação".
// =============================================================================

import type { Game } from './game.js';
import { gaussian, mulberry32 } from './rng.js';

export interface Observer {
  name: string; // nome para mostrar nos relatórios
  size: number; // quantos números a função observe() devolve = nº de entradas da rede
  observe(g: Game): number[];
}

// Padrão: 5 números, todos normalizados para mais ou menos [-1, 1].
export const FULL: Observer = {
  name: 'full',
  size: 5,
  observe(g) {
    const c = g.cfg;
    const [p1, p2] = g.upcoming();
    return [
      g.y / c.height, //                      onde estou (0 = topo, 1 = chão)
      g.vy / c.maxFallSpeed, //               quão rápido estou caindo (negativo = subindo)
      (p1.x - c.birdX) / c.width, //          quão longe está o próximo cano
      (p1.gapY - g.y) / c.height, //          o vão está acima (-) ou abaixo (+) de mim? (y cresce para baixo)
      (p2.gapY - g.y) / c.height, //          o mesmo, para o cano depois dele
    ];
  },
};

// Só os dois números que um humano usaria: "estou acima ou abaixo do vão?" e
// "estou caindo?".
export const MINIMAL: Observer = {
  name: 'minimal',
  size: 2,
  observe(g) {
    const [p1] = g.upcoming();
    return [g.vy / g.cfg.maxFallSpeed, (p1.gapY - g.y) / g.cfg.height];
  },
};

// Sem velocidade: o pássaro sabe onde está, mas não para onde está indo.
export const NO_VELOCITY: Observer = {
  name: 'no-velocity',
  size: 4,
  observe(g) {
    const o = FULL.observe(g);
    o.splice(1, 1); // remove o 2º item (vy)
    return o;
  },
};

// Sem o vão: o pássaro é cego para os canos. Ele só consegue aprender a
// flutuar no lugar. Serve de controle: mostra que a informação do vão é essencial.
export const BLIND: Observer = {
  name: 'blind',
  size: 3,
  observe(g) {
    return FULL.observe(g).slice(0, 3); // só y, vy e dx
  },
};

// A mesma informação que FULL, mas em pixels crus (valores de até ~600), SEM
// normalização. A expectativa era que tanh(600 * w) saturasse a menos que w
// fosse minúsculo, deixando a "paisagem" de gradientes/mutações plana. (No
// experimento 04 isso se mostrou falso para o algoritmo genético; veja o README.)
export const RAW: Observer = {
  name: 'raw-pixels',
  size: 5,
  observe(g) {
    const c = g.cfg;
    const [p1, p2] = g.upcoming();
    return [g.y, g.vy, p1.x - c.birdX, p1.gapY - g.y, p2.gapY - g.y];
  },
};

// Envolve outro Observer e soma "ruído de sensor" gaussiano a cada número,
// simulando um sensor impreciso. `std` (desvio padrão) é o tamanho típico do
// erro, na escala já normalizada: 0,02 de 600 px ≈ 12 px de erro.
export function noisy(base: Observer, std: number, seed = 42): Observer {
  const rng = mulberry32(seed);
  return {
    name: `${base.name}+noise(${std})`,
    size: base.size,
    observe(g) {
      return base.observe(g).map((v) => v + std * gaussian(rng));
    },
  };
}
