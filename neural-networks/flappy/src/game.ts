// =============================================================================
// game.ts — O jogo, no estilo Flappy: sem tela e determinístico.
//
// O JOGO: um pássaro fica parado no eixo horizontal enquanto canos vêm da
// direita para a esquerda. Cada cano tem uma abertura (o "vão"). A cada frame
// o jogador decide uma única coisa: BATER AS ASAS (pular) ou NÃO. Bater as asas
// joga o pássaro para cima e a gravidade puxa para baixo. Encostar em um cano,
// no chão ou no teto mata o pássaro.
//
// "SEM TELA" (headless): este arquivo não desenha nada e não usa relógio.
// Uma chamada a step() = um frame. Por isso dá para simular milhões de frames
// por segundo durante o treino, e "mesma semente -> mesmo jogo" é verdade.
// O visualizador no navegador (viz.ts) só desenha este mesmo estado; ele nunca
// tem uma física própria.
//
// "DETERMINÍSTICO": dadas a mesma configuração, a mesma semente e a mesma
// sequência de decisões, o resultado é sempre idêntico.
//
// Coordenadas: em pixels, e o y CRESCE PARA BAIXO (convenção do canvas HTML).
//   - y = 0 é o topo da tela, y = 600 é o chão.
//   - bater as asas define vy (velocidade vertical) com um valor negativo,
//     ou seja, para cima. A gravidade soma em vy a cada frame (puxa para baixo).
//   - Cano = par vertical de retângulos com um vão centrado em gapY.
//   - Morrer: encostar em um cano, no chão ou no teto.
// =============================================================================

import { mulberry32, type Rng } from './rng.js';

// Todos os parâmetros da física do jogo. Os experimentos alteram alguns deles
// (por exemplo, um vão menor ou mais gravidade) para ver se a rede treinada
// continua funcionando quando as regras mudam.
export interface GameConfig {
  width: number; // largura da tela, em px
  height: number; // altura da tela, em px
  gravity: number; // px / frame²: quanto vy aumenta a cada frame
  flapVelocity: number; // px / frame (negativo = para cima). Bater as asas SUBSTITUI vy, não soma.
  maxFallSpeed: number; // velocidade terminal: o pássaro nunca cai mais rápido que isso, em px / frame
  pipeSpeed: number; // px / frame que o mundo anda para a esquerda
  pipeWidth: number; // largura de cada cano
  pipeGap: number; // tamanho vertical da abertura
  pipeSpacing: number; // distância horizontal entre canos consecutivos
  gapMargin: number; // distância mínima entre o vão e a borda de cima/baixo
  birdX: number; // o pássaro nunca se move na horizontal; quem se move é o mundo
  birdRadius: number; // raio do pássaro
  maxFrames: number; // limite de frames por partida. Chegar nele = "resolveu" esta partida.
}

// A configuração padrão. A 60 frames por segundo, 10.000 frames dariam uns
// 2,8 minutos de jogo, o que equivale a passar por uns 136 canos.
export const DEFAULT_GAME: GameConfig = {
  width: 400,
  height: 600,
  gravity: 0.5,
  flapVelocity: -8,
  maxFallSpeed: 12,
  pipeSpeed: 3,
  pipeWidth: 60,
  pipeGap: 150,
  pipeSpacing: 220,
  gapMargin: 60,
  birdX: 80,
  birdRadius: 12,
  maxFrames: 10_000, // ~136 canos
};

export interface Pipe {
  x: number; // borda esquerda do cano
  gapY: number; // centro da abertura
  passed: boolean; // o pássaro já passou por este cano? (para contar pontos só uma vez)
}

// Uma partida. Cada pássaro em treino ganha a sua própria instância.
export class Game {
  y = 0; // altura do pássaro (centro), em px. Lembre: maior = mais para baixo.
  vy = 0; // velocidade vertical. Negativa = subindo, positiva = caindo.
  frame = 0; // quantos frames já se passaram
  score = 0; // canos ultrapassados (a "pontuação")
  alive = true;
  truncated = false; // a partida acabou por atingir maxFrames, e não por uma batida
  pipes: Pipe[] = [];
  private readonly rng: Rng;

  constructor(
    readonly cfg: GameConfig,
    readonly seed: number,
  ) {
    // A sequência de canos depende SÓ da semente, nunca do que o pássaro faz.
    // É por isso que todos os pássaros de uma geração do algoritmo genético
    // podem compartilhar uma semente e enfrentar exatamente o mesmo percurso.
    // Assim a comparação entre eles é justa.
    this.rng = mulberry32(seed);
    this.y = cfg.height / 2; // começa no meio da tela, parado
    this.spawnPipe(cfg.width); // primeiro cano nasce na borda direita
    this.fillPipes();
  }

  // Cria um cano na posição x com o vão em uma altura aleatória, respeitando a
  // margem para o vão nunca encostar no topo ou no chão.
  private spawnPipe(x: number): void {
    const c = this.cfg;
    const lo = c.gapMargin + c.pipeGap / 2; // centro do vão mais alto possível
    const hi = c.height - c.gapMargin - c.pipeGap / 2; // centro do vão mais baixo possível
    this.pipes.push({ x, gapY: lo + this.rng() * (hi - lo), passed: false });
  }

  // Mantém pelo menos dois canos à frente da borda da tela, para que a rede
  // sempre possa "olhar" o próximo cano e o seguinte (ver features.ts).
  private fillPipes(): void {
    while (this.pipes[this.pipes.length - 1]!.x < this.cfg.width + this.cfg.pipeSpacing) {
      this.spawnPipe(this.pipes[this.pipes.length - 1]!.x + this.cfg.pipeSpacing);
    }
  }

  // Avança o jogo um frame. `flap` = true significa "bater as asas neste frame".
  // Esta é a ÚNICA forma de o jogador (rede neural, regra ou humano) agir.
  step(flap: boolean): void {
    if (!this.alive) return;
    const c = this.cfg;

    // 1. Física do pássaro. Bater as asas zera a velocidade e aplica um
    //    impulso fixo para cima. Depois a gravidade é somada, limitada à
    //    velocidade terminal, e a posição anda conforme a velocidade.
    if (flap) this.vy = c.flapVelocity;
    this.vy = Math.min(this.vy + c.gravity, c.maxFallSpeed);
    this.y += this.vy;

    // 2. O mundo anda para a esquerda. Canos que saíram da tela são removidos
    //    e novos são criados à direita.
    for (const p of this.pipes) p.x -= c.pipeSpeed;
    if (this.pipes[0]!.x + c.pipeWidth < 0) this.pipes.shift();
    this.fillPipes();

    // 3. Pontuação: um cano conta como "passado" quando a borda direita dele
    //    fica totalmente atrás do pássaro.
    for (const p of this.pipes) {
      if (!p.passed && p.x + c.pipeWidth < c.birdX - c.birdRadius) {
        p.passed = true;
        this.score++;
      }
    }

    // 4. Fim de jogo: bateu em algo, ou sobreviveu até o limite de frames.
    this.frame++;
    if (this.collides()) {
      this.alive = false;
    } else if (this.frame >= c.maxFrames) {
      this.alive = false;
      this.truncated = true;
    }
  }

  // Teste de colisão com caixas alinhadas aos eixos: o pássaro é tratado como
  // um quadrado de lado 2r em vez de um círculo. Isso é um pouco mais rigoroso
  // que um teste de círculo de verdade nos cantos dos canos, mas não atrapalha
  // o aprendizado.
  collides(): boolean {
    const c = this.cfg;
    const r = c.birdRadius;
    if (this.y - r < 0 || this.y + r > c.height) return true; // teto ou chão
    for (const p of this.pipes) {
      // O pássaro está horizontalmente "dentro" deste cano?
      const overlapX = c.birdX + r > p.x && c.birdX - r < p.x + c.pipeWidth;
      if (!overlapX) continue;
      // Se sim, ele precisa estar inteiro dentro do vão, senão bateu.
      if (this.y - r < p.gapY - c.pipeGap / 2 || this.y + r > p.gapY + c.pipeGap / 2) return true;
    }
    return false;
  }

  // Os canos que o pássaro ainda não ultrapassou por completo, do mais próximo
  // ao mais distante. Retorna os dois primeiros: "o próximo" e "o seguinte".
  upcoming(): [Pipe, Pipe] {
    const c = this.cfg;
    const ahead = this.pipes.filter((p) => p.x + c.pipeWidth > c.birdX - c.birdRadius);
    return [ahead[0]!, ahead[1]!];
  }
}
