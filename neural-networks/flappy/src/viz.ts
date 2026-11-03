// =============================================================================
// viz.ts — Laboratório no navegador: assista, controle e salve a neuroevolução.
//
//   npm run viz   (empacota em web/bundle.js)   e depois abra web/index.html
//
// O que você vê: N pássaros (50 por padrão), cada um controlado por uma rede
// neural diferente, jogando o MESMO percurso ao mesmo tempo. Quando todos
// morrem, o algoritmo genético cria a próxima geração a partir dos melhores,
// e tudo recomeça.
//
// O que dá para fazer:
//   - Controlar o tempo: pausar, avançar 1 frame, pular uma geração inteira,
//     mudar a velocidade ou ligar o modo turbo (o máximo que o navegador aguenta).
//   - Mudar o algoritmo genético AO VIVO (mutação, elitismo, torneio,
//     cruzamento, percursos por avaliação, tipo de aptidão): vale a partir da
//     próxima geração.
//   - Mudar a rede (tamanho, entradas) e a física do jogo (vão, gravidade,
//     velocidade dos canos): exige recomeçar.
//   - Ver: o gráfico de progresso por geração, a rede do líder "pensando" e a
//     superfície de decisão (o mapa de quando a rede bate as asas).
//   - Salvar: a sessão inteira é salva no navegador automaticamente (dá para
//     fechar e continuar depois), e o campeão pode ser exportado/importado como
//     .json, no mesmo formato que `npm run ga` gera em out/champion.json.
//
// COMO O CAMPEÃO É ESCOLHIDO (e por que não é só "o recorde"):
// A cada geração, o melhor indivíduo (pela aptidão) é testado em 30 percursos
// de VALIDAÇÃO que o treino nunca usa. Se ele sobreviver a mais percursos que o
// campeão atual, vira o novo campeão, e só então é medido nos 30 percursos de
// TESTE (outro conjunto reservado). Um recorde alto em um único percurso pode
// ser sorte; a validação mostra quão bem a rede joga de verdade.
//
// Usa os MESMOS game.ts / nn.ts / neuroevolution.ts dos experimentos: o
// visualizador só desenha o estado e não tem física própria.
// =============================================================================
import { DEFAULT_GAME, Game, type GameConfig } from './game.js';
import { FULL, MINIMAL, type Observer } from './features.js';
import { DEFAULT_GA, fitnessOf, nextGeneration, type GAConfig } from './neuroevolution.js';
import { MLP, sigmoid } from './nn.js';
import { mulberry32, randInt, type Rng } from './rng.js';
import { evaluate, netPolicy, runEpisode, TEST_SEEDS, VALIDATION_SEEDS, type EpisodeResult, type EvalSummary } from './sim.js';

// =============================================================================
// Configurações (lidas do painel)
// =============================================================================

type ObsName = 'full' | 'minimal';

// Cada chave aqui tem um elemento com o MESMO id em web/index.html.
interface Settings {
  // Exigem recomeçar (mudam a rede ou o jogo):
  pop: number;
  hidden: number;
  obs: ObsName;
  pipeGap: number;
  gravity: number;
  pipeSpeed: number;
  // Valem ao vivo, a partir da próxima geração:
  elite: number;
  tournament: number;
  mutationRate: number;
  mutationStd: number;
  crossover: boolean;
  episodes: number;
  fitness: GAConfig['fitness'];
}

const DEFAULT_SETTINGS: Settings = {
  pop: 50,
  hidden: 6,
  obs: 'full',
  pipeGap: DEFAULT_GAME.pipeGap,
  gravity: DEFAULT_GAME.gravity,
  pipeSpeed: DEFAULT_GAME.pipeSpeed,
  elite: DEFAULT_GA.elite,
  tournament: DEFAULT_GA.tournament,
  mutationRate: DEFAULT_GA.mutationRate,
  mutationStd: DEFAULT_GA.mutationStd,
  crossover: DEFAULT_GA.crossover,
  episodes: DEFAULT_GA.episodes,
  fitness: DEFAULT_GA.fitness,
};
const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];
const RESTART_KEYS: (keyof Settings)[] = ['pop', 'hidden', 'obs', 'pipeGap', 'gravity', 'pipeSpeed'];

// --- Atalhos para elementos da página ----------------------------------------
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const gameCanvas = $<HTMLCanvasElement>('game');
const ctx = gameCanvas.getContext('2d')!;
const netCanvas = $<HTMLCanvasElement>('net');
const nctx = netCanvas.getContext('2d')!;
const surfCanvas = $<HTMLCanvasElement>('surface');
const sctx = surfCanvas.getContext('2d')!;
const chartCanvas = $<HTMLCanvasElement>('chart');
const cctx = chartCanvas.getContext('2d')!;
const speedEl = $<HTMLInputElement>('speed');
const turboEl = $<HTMLInputElement>('turbo');
const statsEl = $('stats');
const statusEl = $('status');
const pendingEl = $('pending');

// Lê o painel. Valores inválidos voltam para o padrão.
function readSettings(): Settings {
  const s: Record<string, unknown> = {};
  for (const k of SETTING_KEYS) {
    const el = $<HTMLInputElement>(k);
    const d = DEFAULT_SETTINGS[k];
    if (typeof d === 'boolean') s[k] = el.checked;
    else if (typeof d === 'number') {
      const v = Number(el.value);
      s[k] = Number.isFinite(v) ? v : d;
    } else s[k] = el.value;
  }
  return s as unknown as Settings;
}

// Escreve no painel (usado ao restaurar uma sessão salva).
function writeSettings(s: Settings): void {
  for (const k of SETTING_KEYS) {
    const el = $<HTMLInputElement>(k);
    const v = s[k];
    if (typeof v === 'boolean') el.checked = v;
    else el.value = String(v);
  }
  refreshOutputs();
}

// Mostra o valor atual ao lado de cada controle deslizante.
function refreshOutputs(): void {
  document.querySelectorAll<HTMLInputElement>('input[type=range]').forEach((el) => {
    const out = document.getElementById(`${el.id}-out`);
    if (out) out.textContent = el.value;
  });
}

const observerOf = (name: ObsName): Observer => (name === 'minimal' ? MINIMAL : FULL);
const gameFrom = (s: Pick<Settings, 'pipeGap' | 'gravity' | 'pipeSpeed'>): GameConfig => ({
  ...DEFAULT_GAME,
  pipeGap: s.pipeGap,
  gravity: s.gravity,
  pipeSpeed: s.pipeSpeed,
});
const sizesFor = (s: Settings): number[] => (s.hidden > 0 ? [observerOf(s.obs).size, s.hidden, 1] : [observerOf(s.obs).size, 1]);

// As configurações "ao vivo" no formato que nextGeneration() espera.
function gaConfig(): GAConfig {
  return {
    ...DEFAULT_GA,
    elite: settings.elite,
    tournament: Math.max(1, settings.tournament),
    mutationRate: settings.mutationRate,
    mutationStd: settings.mutationStd,
    crossover: settings.crossover,
    episodes: Math.max(1, settings.episodes),
    fitness: settings.fitness,
  };
}

// =============================================================================
// Estado da simulação
// =============================================================================

// Uma linha do histórico, por geração.
interface GenRecord {
  gen: number;
  best: number; // canos do melhor pássaro no percurso visível
  mean: number; // média de canos da população no percurso visível
  val: number; // fração dos percursos de validação que o melhor (por aptidão) sobrevive
}

// O campeão guardado. Os três primeiros campos são o formato de out/champion.json,
// então o arquivo exportado funciona com `npm run inspect`.
interface Champion {
  sizes: number[];
  observer: ObsName;
  params: number[];
  gen: number | null; // geração em que foi encontrado (null = importado sem essa info)
  game: Pick<GameConfig, 'pipeGap' | 'gravity' | 'pipeSpeed'>; // física em que foi treinado e medido
  val: EvalSummary;
  test: EvalSummary;
}

let settings: Settings = { ...DEFAULT_SETTINGS };
let gameCfg: GameConfig = DEFAULT_GAME;
let obs: Observer = FULL;
let net = new MLP([FULL.size, 6, 1]);
let rng: Rng = mulberry32(1);
let pop: Float64Array[] = []; // os pesos de cada pássaro (um genoma por pássaro)
let games: Game[] = []; // a partida de cada pássaro (mesmo índice que `pop`)
let gen = 0;
let bestEver = 0;
let history: GenRecord[] = [];
let champion: Champion | null = null;
let paused = false;
let dirty = false; // há algo novo para salvar

// Modo "assistir o campeão": só o campeão joga, percurso após percurso.
interface ChampionRun {
  net: MLP;
  obs: Observer;
  params: Float64Array;
  game: Game;
  runs: number;
  solved: number;
  totalScore: number;
}
let watching: ChampionRun | null = null;

// =============================================================================
// Evolução
// =============================================================================

// Recomeça do zero com as configurações atuais do painel.
function reset(): void {
  if (champion && !confirm('Recomeçar apaga o campeão atual. Exporte-o antes se quiser guardá-lo. Continuar?')) return;
  settings = readSettings();
  gameCfg = gameFrom(settings);
  obs = observerOf(settings.obs);
  net = new MLP(sizesFor(settings));
  rng = mulberry32(Date.now() >>> 0); // semente nova a cada reinício, para variar
  pop = Array.from({ length: settings.pop }, () => net.init(rng));
  gen = 0;
  bestEver = 0;
  history = [];
  champion = null;
  stopWatching();
  pendingEl.hidden = true;
  startGeneration();
  dirty = true;
  setStatus('Recomeçado com as novas configurações.');
}

// Cria uma partida nova para cada pássaro, todas com a mesma semente.
function startGeneration(): void {
  const seed = randInt(rng);
  games = pop.map(() => new Game(gameCfg, seed));
}

function resultOf(g: Game): EpisodeResult {
  const [p1] = g.upcoming();
  return { frames: g.frame, score: g.score, truncated: g.truncated, gapDist: Math.abs(g.y - p1.gapY) / g.cfg.height };
}

const better = (a: EvalSummary, b: EvalSummary) => a.solvedFrac > b.solvedFrac || (a.solvedFrac === b.solvedFrac && a.meanScore > b.meanScore);

// Todos morreram: calcula a aptidão, atualiza o campeão e gera a próxima população.
function endGeneration(): void {
  const ga = gaConfig();

  // Aptidão = média entre o percurso visível e (episodes - 1) percursos extras,
  // jogados sem desenhar. Todos os pássaros jogam os mesmos percursos extras.
  // Mais percursos = avaliação menos sujeita à sorte (ver README §5), mas a
  // virada de geração demora um pouco mais.
  const extraSeeds = Array.from({ length: ga.episodes - 1 }, () => randInt(rng));
  const fit = games.map((g, i) => {
    let f = fitnessOf(resultOf(g), ga.fitness);
    for (const s of extraSeeds) f += fitnessOf(runEpisode(netPolicy(net, pop[i]!, obs), s, gameCfg), ga.fitness);
    return f / ga.episodes;
  });

  const scores = games.map((g) => g.score);
  const best = Math.max(...scores);
  bestEver = Math.max(bestEver, best);

  // O melhor pela aptidão vai para a validação.
  let bi = 0;
  for (let i = 1; i < fit.length; i++) if (fit[i]! > fit[bi]!) bi = i;
  const policy = netPolicy(net, pop[bi]!, obs);
  const val = evaluate(policy, VALIDATION_SEEDS, gameCfg);
  if (!champion || better(val, champion.val)) {
    champion = {
      sizes: [...net.sizes],
      observer: settings.obs,
      params: Array.from(pop[bi]!),
      gen,
      game: { pipeGap: gameCfg.pipeGap, gravity: gameCfg.gravity, pipeSpeed: gameCfg.pipeSpeed },
      val,
      test: evaluate(policy, TEST_SEEDS, gameCfg),
    };
  }

  history.push({ gen, best, mean: scores.reduce((a, b) => a + b, 0) / scores.length, val: val.solvedFrac });
  pop = nextGeneration(pop, fit, ga, rng);
  gen++;
  dirty = true;
  startGeneration();
}

// Avança um frame. No modo evolução, todos os pássaros vivos; no modo
// campeão, só ele.
function tick(): void {
  if (watching) {
    const w = watching;
    w.game.step(w.net.predict(w.params, w.obs.observe(w.game)) > 0);
    if (!w.game.alive) {
      w.runs++;
      w.totalScore += w.game.score;
      if (w.game.truncated) w.solved++;
      w.game = new Game(w.game.cfg, (Date.now() + w.runs) >>> 0); // percurso novo, nunca visto
    }
    return;
  }
  let anyAlive = false;
  for (let i = 0; i < games.length; i++) {
    const g = games[i]!;
    if (!g.alive) continue;
    g.step(net.predict(pop[i]!, obs.observe(g)) > 0); // a rede decide: bater se saída > 0
    anyAlive ||= g.alive;
  }
  if (!anyAlive) endGeneration();
}

// Roda frames até a geração atual terminar (sem desenhar no meio).
function skipGeneration(): void {
  if (watching) return;
  const g0 = gen;
  for (let n = 0; gen === g0 && n < 1_000_000; n++) tick();
}

// O "líder": o pássaro vivo que está há mais tempo no jogo.
function leader(): number {
  let bi = -1;
  for (let i = 0; i < games.length; i++) if (games[i]!.alive && (bi < 0 || games[i]!.frame > games[bi]!.frame)) bi = i;
  return bi;
}

// --- Modo "assistir o campeão" ---------------------------------------------
function watchChampion(): void {
  if (!champion) return setStatus('Ainda não há campeão. Deixe rodar pelo menos uma geração.');
  watching = {
    net: new MLP(champion.sizes),
    obs: observerOf(champion.observer),
    params: Float64Array.from(champion.params),
    game: new Game(gameFrom(champion.game), Date.now() >>> 0),
    runs: 0,
    solved: 0,
    totalScore: 0,
  };
  $('watch').textContent = 'voltar à evolução';
  setStatus('Assistindo o campeão em percursos novos. A evolução fica pausada enquanto isso.');
}
function stopWatching(): void {
  watching = null;
  $('watch').textContent = 'assistir o campeão';
}

// =============================================================================
// Desenho
// =============================================================================

// Lê uma cor definida no CSS (permite tema claro/escuro).
const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

// O que está "em foco" agora: a rede e a partida que os painéis mostram.
interface View {
  net: MLP;
  obs: Observer;
  params: Float64Array;
  game: Game;
}

function draw(): void {
  // Escolhe as partidas a desenhar e o pássaro em foco.
  let all: Game[];
  let lead: number;
  let view: View | null = null;
  if (watching) {
    all = [watching.game];
    lead = 0;
    view = { net: watching.net, obs: watching.obs, params: watching.params, game: watching.game };
  } else {
    all = games;
    lead = leader();
    if (lead >= 0) view = { net, obs, params: pop[lead]!, game: games[lead]! };
  }
  const ref = all[lead >= 0 ? lead : 0]!;
  const c = ref.cfg;

  // Fundo e canos (um retângulo acima do vão e outro abaixo).
  ctx.fillStyle = css('--sky');
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = css('--pipe');
  for (const p of ref.pipes) {
    ctx.fillRect(p.x, 0, c.pipeWidth, p.gapY - c.pipeGap / 2);
    ctx.fillRect(p.x, p.gapY + c.pipeGap / 2, c.pipeWidth, c.height);
  }

  // Pássaros vivos translúcidos; o líder opaco, com a "visão" dele desenhada.
  ctx.fillStyle = css('--bird-faint');
  for (let i = 0; i < all.length; i++) {
    const g = all[i]!;
    if (!g.alive || i === lead) continue;
    ctx.beginPath();
    ctx.arc(c.birdX, g.y, c.birdRadius, 0, Math.PI * 2);
    ctx.fill();
  }
  if (view) {
    const g = view.game;
    const [p1] = g.upcoming();
    ctx.strokeStyle = css('--sense');
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(c.birdX, g.y);
    ctx.lineTo(p1.x, p1.gapY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = css('--bird');
    ctx.beginPath();
    ctx.arc(c.birdX, g.y, c.birdRadius, 0, Math.PI * 2);
    ctx.fill();
  }

  // Pontuação do líder e aviso de pausa.
  ctx.fillStyle = css('--ink');
  ctx.font = 'bold 28px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(String(ref.score), c.width / 2, 44);
  if (paused) {
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.fillText('PAUSADO (espaço para continuar)', c.width / 2, c.height / 2);
  }
  ctx.textAlign = 'start';

  if (view) {
    const input = view.obs.observe(view.game);
    drawNet(view, input);
    drawSurface(view, input);
  }
  drawChart();
  drawStats(lead);
}

const pctTxt = (x: number) => `${(x * 100).toFixed(0)}%`;

function drawStats(lead: number): void {
  const lines: string[] = [];
  if (watching) {
    const w = watching;
    lines.push(
      'modo           assistindo o campeão',
      `canos agora    ${w.game.score}`,
      `percursos      ${w.runs} jogados, ${w.solved} até o fim${w.runs ? ` (${pctTxt(w.solved / w.runs)})` : ''}`,
      `média          ${w.runs ? (w.totalScore / w.runs).toFixed(1) : '-'} canos por percurso`,
    );
  } else {
    const alive = games.filter((g) => g.alive).length;
    const g = lead >= 0 ? games[lead]! : null;
    lines.push(
      'modo           evolução',
      `geração        ${gen}   (frame ${g ? g.frame : 0})`,
      `vivos          ${alive} / ${games.length}`,
      `recorde        ${bestEver} canos em um percurso`,
      `rede           ${net.sizes.join('-')} (${net.paramCount} pesos)`,
    );
  }
  if (champion) {
    lines.push(
      '',
      `CAMPEÃO        ${champion.gen === null ? 'importado' : `da geração ${champion.gen}`}, rede ${champion.sizes.join('-')}`,
      '               até o fim   média de canos',
      `  validação    ${pctTxt(champion.val.solvedFrac).padStart(9)}   ${champion.val.meanScore.toFixed(1).padStart(14)}`,
      `  teste        ${pctTxt(champion.test.solvedFrac).padStart(9)}   ${champion.test.meanScore.toFixed(1).padStart(14)}`,
    );
  }
  statsEl.textContent = lines.join('\n');
}

// Gráfico do progresso: uma coluna por geração.
//   laranja  = canos do melhor no percurso visível (eixo esquerdo)
//   cinza    = média de canos da população (eixo esquerdo)
//   azul     = % dos 30 percursos de validação que o melhor sobrevive (eixo direito)
function drawChart(): void {
  const W = chartCanvas.width;
  const H = chartCanvas.height;
  const L = 30; // margem esquerda (eixo de canos)
  const R = 34; // margem direita (eixo de %)
  const T = 18; // margem de cima (legenda)
  const B = 18; // margem de baixo (eixo das gerações)
  cctx.clearRect(0, 0, W, H);
  cctx.font = '10px ui-monospace, monospace';
  cctx.fillStyle = css('--muted');
  if (history.length < 2) {
    cctx.fillText('o gráfico aparece depois de 2 gerações', L, H / 2);
    return;
  }
  const n = history.length;
  const top = Math.max(10, ...history.map((h) => h.best));
  const x = (i: number) => L + (i / (n - 1)) * (W - L - R);
  const yPipes = (v: number) => H - B - (v / top) * (H - T - B);
  const yPct = (v: number) => H - B - v * (H - T - B);

  // Eixos e rótulos.
  cctx.strokeStyle = css('--grid');
  cctx.lineWidth = 1;
  for (const f of [0, 0.5, 1]) {
    const y = H - B - f * (H - T - B);
    cctx.beginPath();
    cctx.moveTo(L, y);
    cctx.lineTo(W - R, y);
    cctx.stroke();
    cctx.fillText(String(Math.round(f * top)), 2, y + 3);
    cctx.fillText(`${f * 100}%`, W - R + 4, y + 3);
  }
  cctx.fillText(`ger. ${history[0]!.gen}`, L, H - 4);
  const lastTxt = `ger. ${history[n - 1]!.gen}`;
  cctx.fillText(lastTxt, W - R - cctx.measureText(lastTxt).width, H - 4);

  const line = (color: string, y: (h: GenRecord) => number) => {
    cctx.strokeStyle = color;
    cctx.lineWidth = 1.5;
    cctx.beginPath();
    history.forEach((h, i) => (i === 0 ? cctx.moveTo(x(i), y(h)) : cctx.lineTo(x(i), y(h))));
    cctx.stroke();
  };
  line(css('--muted'), (h) => yPipes(h.mean));
  line(css('--bird'), (h) => yPipes(h.best));
  line(css('--pos'), (h) => yPct(h.val));

  // Legenda.
  const legend: [string, string][] = [
    [css('--bird'), 'melhor'],
    [css('--muted'), 'média'],
    [css('--pos'), 'validação %'],
  ];
  let lx = L;
  for (const [color, label] of legend) {
    cctx.fillStyle = color;
    cctx.fillRect(lx, 5, 10, 3);
    cctx.fillStyle = css('--ink');
    cctx.fillText(label, lx + 13, 10);
    lx += cctx.measureText(label).width + 24;
  }
}

// Superfície de decisão: para a rede em foco, a probabilidade de bater as asas
// em cada combinação de dy1 (vão acima/abaixo, eixo vertical) × vy (velocidade,
// eixo horizontal). As outras entradas ficam com os valores atuais do pássaro.
// O círculo marca a situação atual do pássaro.
const SURF_VY = Array.from({ length: 21 }, (_, i) => -8 + i); // px/frame
const SURF_DY = Array.from({ length: 16 }, (_, i) => -0.3 + (i * 0.6) / 15); // normalizado; negativo = vão ACIMA
function drawSurface(v: View, input: number[]): void {
  const W = surfCanvas.width;
  const H = surfCanvas.height;
  const L = 56;
  const B = 30;
  const T = 4;
  const R = 6;
  sctx.clearRect(0, 0, W, H);
  const vyIdx = v.obs === MINIMAL ? 0 : 1; // posição de vy no vetor de entrada
  const dyIdx = v.obs === MINIMAL ? 1 : 3; // posição de dy1
  const maxFall = v.game.cfg.maxFallSpeed;
  const cw = (W - L - R) / SURF_VY.length;
  const ch = (H - T - B) / SURF_DY.length;
  const x = [...input];
  sctx.fillStyle = css('--pos');
  SURF_DY.forEach((dy, r) => {
    SURF_VY.forEach((vy, col) => {
      x[vyIdx] = vy / maxFall;
      x[dyIdx] = dy;
      sctx.globalAlpha = sigmoid(v.net.predict(v.params, x)); // opaco = bate as asas
      sctx.fillRect(L + col * cw, T + r * ch, cw + 0.5, ch + 0.5);
    });
  });
  sctx.globalAlpha = 1;

  // Onde o pássaro está agora.
  const cx = L + ((input[vyIdx]! * maxFall - SURF_VY[0]!) / (SURF_VY.length - 1)) * (W - L - R - cw) + cw / 2;
  const cy = T + ((Math.max(-0.3, Math.min(0.3, input[dyIdx]!)) + 0.3) / 0.6) * (H - T - B - ch) + ch / 2;
  sctx.strokeStyle = css('--sense');
  sctx.lineWidth = 2;
  sctx.beginPath();
  sctx.arc(cx, cy, 5, 0, Math.PI * 2);
  sctx.stroke();

  // Rótulos dos eixos.
  sctx.fillStyle = css('--ink');
  sctx.font = '10px ui-monospace, monospace';
  sctx.fillText('vão', 4, T + 10);
  sctx.fillText('acima', 4, T + 22);
  sctx.fillText('vão', 4, H - B - 14);
  sctx.fillText('abaixo', 4, H - B - 2);
  sctx.fillText('subindo', L, H - B + 12);
  const fall = 'caindo';
  sctx.fillText(fall, W - R - sctx.measureText(fall).width, H - B + 12);
  sctx.fillStyle = css('--muted');
  sctx.fillText('← velocidade vertical (vy) →', L + 40, H - 4);
}

// Desenha a rede em foco: neurônios como círculos (preenchimento = ativação
// atual), pesos como linhas (cor = sinal, espessura = |w|).
function drawNet(v: View, input: number[]): void {
  const W = netCanvas.width;
  const H = netCanvas.height;
  nctx.clearRect(0, 0, W, H);
  const acts = v.net.forward(v.params, input);
  // Posição (x, y) de cada neurônio: uma coluna por camada, espaçados na vertical.
  const pos = v.net.sizes.map((n, l) =>
    Array.from({ length: n }, (_, i) => [((l + 0.5) / v.net.sizes.length) * W, ((i + 1) / (n + 1)) * H] as const),
  );
  // Linhas (pesos).
  let off = 0;
  for (let l = 0; l < v.net.layers; l++) {
    const nin = v.net.sizes[l]!;
    const nout = v.net.sizes[l + 1]!;
    for (let o = 0; o < nout; o++)
      for (let i = 0; i < nin; i++) {
        const w = v.params[off + o * nin + i]!;
        nctx.strokeStyle = w > 0 ? css('--pos') : css('--neg');
        nctx.lineWidth = Math.min(4, Math.abs(w) * 1.2);
        nctx.beginPath();
        nctx.moveTo(...pos[l]![i]!);
        nctx.lineTo(...pos[l + 1]![o]!);
        nctx.stroke();
      }
    off += nout * nin + nout;
  }
  // Círculos (neurônios). A saída é convertida de logit para [-1, 1] via sigmoid.
  const labels = v.obs === MINIMAL ? ['vy', 'dy1'] : ['y', 'vy', 'dx', 'dy1', 'dy2'];
  const radius = Math.max(4, Math.min(10, H / (2.4 * Math.max(...v.net.sizes))));
  pos.forEach((layer, l) =>
    layer.forEach(([x, y], i) => {
      const raw = acts[l]![i]!;
      const a = l === v.net.layers ? sigmoid(raw) * 2 - 1 : Math.max(-1, Math.min(1, raw));
      nctx.fillStyle = a >= 0 ? css('--pos') : css('--neg');
      nctx.globalAlpha = 0.25 + 0.75 * Math.abs(a);
      nctx.beginPath();
      nctx.arc(x, y, radius, 0, Math.PI * 2);
      nctx.fill();
      nctx.globalAlpha = 1;
      nctx.fillStyle = css('--ink');
      nctx.font = '11px ui-monospace, monospace';
      if (l === 0) nctx.fillText(labels[i] ?? '', x - 40, y + 4);
      if (l === v.net.layers) nctx.fillText(`${sigmoid(raw) > 0.5 ? 'BATE' : 'espera'} ${(sigmoid(raw) * 100).toFixed(0)}%`, x - 30, y + radius + 14);
    }),
  );
}

// =============================================================================
// Salvar e carregar
// =============================================================================
//
// Duas formas:
//   1. Automática: a sessão inteira (configurações, população, histórico,
//      campeão) vai para o localStorage do navegador a cada ~2 s quando algo
//      muda. Ao reabrir a página, ela continua de onde parou. Fica só neste
//      navegador; aba anônima ou limpar os dados do site apaga.
//   2. Manual: exportar o campeão como .json (para guardar, comparar ou usar
//      com `npm run inspect`) e importar um .json (por exemplo, o
//      out/champion.json gerado por `npm run ga`).

const STORAGE_KEY = 'flappy-neuroevolution-v1';
let lastSave = 0;

function setStatus(msg: string): void {
  statusEl.textContent = msg;
}

function save(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ settings, gen, bestEver, history: history.slice(-5000), pop: pop.map((p) => Array.from(p)), champion }),
    );
    $('saved').textContent = `sessão salva no navegador às ${new Date().toLocaleTimeString()}`;
  } catch {
    $('saved').textContent = 'não foi possível salvar no navegador (armazenamento bloqueado ou cheio)';
  }
  dirty = false;
  lastSave = performance.now();
}

function maybeSave(): void {
  if (dirty && performance.now() - lastSave > 2000) save();
}

// Tenta continuar uma sessão salva. Devolve false se não houver (ou se estiver inválida).
function restore(): boolean {
  let d: { settings?: Partial<Settings>; gen?: number; bestEver?: number; history?: GenRecord[]; pop?: number[][]; champion?: Champion | null };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    d = JSON.parse(raw);
  } catch {
    return false;
  }
  const s: Settings = { ...DEFAULT_SETTINGS, ...d.settings };
  const n = new MLP(sizesFor(s));
  if (!Array.isArray(d.pop) || d.pop.length === 0 || d.pop.some((p) => !Array.isArray(p) || p.length !== n.paramCount)) return false;
  writeSettings(s);
  settings = s;
  gameCfg = gameFrom(s);
  obs = observerOf(s.obs);
  net = n;
  rng = mulberry32(Date.now() >>> 0);
  pop = d.pop.map((p) => Float64Array.from(p));
  gen = d.gen ?? 0;
  bestEver = d.bestEver ?? 0;
  history = Array.isArray(d.history) ? d.history : [];
  champion = d.champion ?? null;
  startGeneration();
  setStatus(`Sessão salva restaurada: continuando da geração ${gen}.`);
  return true;
}

function exportChampion(): void {
  if (!champion) return setStatus('Ainda não há campeão para exportar.');
  const blob = new Blob([JSON.stringify({ ...champion, exportedAt: new Date().toISOString() }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `campeao-ger${champion.gen ?? 'x'}-val${Math.round(champion.val.solvedFrac * 100)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  setStatus('Campeão exportado. Para usar com o terminal: copie para out/champion.json e rode `npm run inspect`.');
}

async function importChampion(file: File): Promise<void> {
  try {
    const d = JSON.parse(await file.text()) as Partial<Champion>;
    if (!Array.isArray(d.sizes) || !Array.isArray(d.params)) throw new Error('faltam os campos "sizes" e "params"');
    const n = new MLP(d.sizes);
    if (d.params.length !== n.paramCount) throw new Error(`a rede ${d.sizes.join('-')} precisa de ${n.paramCount} parâmetros, o arquivo tem ${d.params.length}`);
    const observer: ObsName = d.sizes[0] === MINIMAL.size ? 'minimal' : 'full';
    if (observerOf(observer).size !== d.sizes[0]) throw new Error(`nenhum conjunto de entradas tem tamanho ${d.sizes[0]}`);
    const game = d.game ?? { pipeGap: DEFAULT_GAME.pipeGap, gravity: DEFAULT_GAME.gravity, pipeSpeed: DEFAULT_GAME.pipeSpeed };
    // Mede de novo aqui, em vez de confiar nos números do arquivo.
    const policy = netPolicy(n, Float64Array.from(d.params), observerOf(observer));
    const cfg = gameFrom(game);
    const imported: Champion = {
      sizes: d.sizes,
      observer,
      params: d.params,
      gen: typeof d.gen === 'number' ? d.gen : null,
      game,
      val: evaluate(policy, VALIDATION_SEEDS, cfg),
      test: evaluate(policy, TEST_SEEDS, cfg),
    };
    // Não jogar fora sem querer um campeão melhor que o importado.
    if (
      champion &&
      better(champion.val, imported.val) &&
      !confirm(`O campeão atual é melhor na validação (${pctTxt(champion.val.solvedFrac)} vs ${pctTxt(imported.val.solvedFrac)}). Substituir mesmo assim?`)
    ) {
      return setStatus('Importação cancelada; o campeão atual foi mantido.');
    }
    champion = imported;
    dirty = true;
    watchChampion();
    setStatus(`Campeão importado de ${file.name}: validação ${pctTxt(champion.val.solvedFrac)}, teste ${pctTxt(champion.test.solvedFrac)}. Assistindo agora.`);
  } catch (e) {
    setStatus(`Não foi possível importar ${file.name}: ${(e as Error).message}`);
  }
}

function clearSaved(): void {
  if (!confirm('Apagar a sessão salva neste navegador? A simulação atual continua rodando.')) return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* armazenamento indisponível: nada a apagar */
  }
  dirty = false;
  $('saved').textContent = 'sessão salva apagada (volta a salvar quando algo mudar)';
}

// =============================================================================
// Controles
// =============================================================================

function togglePause(): void {
  paused = !paused;
  $('pause').textContent = paused ? 'continuar' : 'pausar';
}

$('pause').addEventListener('click', togglePause);
$('step').addEventListener('click', () => {
  if (!paused) togglePause();
  tick();
});
$('skip').addEventListener('click', skipGeneration);
$('reset').addEventListener('click', reset);
$('watch').addEventListener('click', () => {
  if (!watching) return watchChampion();
  stopWatching();
  setStatus('De volta à evolução.');
});
$('export').addEventListener('click', exportChampion);
$('import').addEventListener('click', () => $<HTMLInputElement>('importFile').click());
$<HTMLInputElement>('importFile').addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  if (f) void importChampion(f);
  input.value = '';
});
$('clearSaved').addEventListener('click', clearSaved);

// Configurações ao vivo valem na hora; as que exigem recomeçar só mostram um aviso.
for (const k of SETTING_KEYS) {
  $(k).addEventListener('input', () => {
    refreshOutputs();
    const s = readSettings();
    if (RESTART_KEYS.includes(k)) {
      pendingEl.hidden = RESTART_KEYS.every((r) => s[r] === settings[r]);
    } else {
      settings = { ...settings, [k]: s[k] };
      dirty = true;
    }
  });
}
speedEl.addEventListener('input', refreshOutputs);

// Atalhos de teclado (ignorados enquanto você digita em um campo).
document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(t.tagName)) return;
  if (e.code === 'Space') {
    e.preventDefault();
    togglePause();
  } else if (e.key === 'n') skipGeneration();
  else if (e.key === '.') {
    if (!paused) togglePause();
    tick();
  }
});

// Salva ao fechar ou trocar de aba.
window.addEventListener('pagehide', () => dirty && save());

// =============================================================================
// Laço principal
// =============================================================================
// A cada quadro de tela (~60 por segundo): avança `speed` frames de jogo (ou,
// no turbo, quantos couberem em ~14 ms), redesenha e salva se preciso.
function loop(): void {
  if (!paused) {
    if (turboEl.checked) {
      // O limite de rodadas é uma trava de segurança caso o relógio não avance.
      const t0 = performance.now();
      let rounds = 0;
      do {
        for (let k = 0; k < 100; k++) tick();
      } while (performance.now() - t0 < 14 && ++rounds < 500);
    } else {
      const steps = Number(speedEl.value);
      for (let k = 0; k < steps; k++) tick();
    }
  }
  draw();
  maybeSave();
  requestAnimationFrame(loop);
}

refreshOutputs();
if (!restore()) {
  settings = readSettings();
  gameCfg = gameFrom(settings);
  obs = observerOf(settings.obs);
  net = new MLP(sizesFor(settings));
  rng = mulberry32(Date.now() >>> 0);
  pop = Array.from({ length: settings.pop }, () => net.init(rng));
  startGeneration();
  setStatus('Nova sessão. Dica: ligue o turbo para as gerações passarem rápido.');
}
loop();
