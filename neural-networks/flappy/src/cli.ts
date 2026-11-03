// =============================================================================
// cli.ts — Utilidades de linha de comando para os experimentos.
//
// 1. Leitor minúsculo de argumentos no formato --chave=valor.
//    Permite ajustar qualquer experimento sem editar código. Exemplo:
//      npm run ga -- --hidden=2 --seed=7
//    (o `--` sozinho diz ao npm "o que vem depois vai para o script, não para mim")
//
// 2. saveOutput(): salva tudo o que o experimento imprime em um arquivo em
//    results/, com data e hora no nome, para nenhum resultado se perder.
//    Desligue com --save=0.
// =============================================================================
import { appendFileSync, mkdirSync } from 'node:fs';
import { basename } from 'node:path';
import { format } from 'node:util';

const parsed: Record<string, string> = {};
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)=(.*)$/.exec(a);
  if (m) parsed[m[1]!] = m[2]!;
}
// Lê um argumento numérico; se não foi passado, devolve o padrão `d`.
export const argNum = (k: string, d: number): number => (k in parsed ? Number(parsed[k]) : d);
// Lê um argumento de texto; se não foi passado, devolve o padrão `d`.
export const argStr = (k: string, d: string): string => parsed[k] ?? d;

// Passa a copiar cada console.log para results/<experimento>_<data-hora>.txt.
// O arquivo começa com um cabeçalho dizendo quando e com quais argumentos o
// experimento rodou, para dar para reproduzi-lo depois.
export function saveOutput(): void {
  if (argNum('save', 1) === 0) return;
  const script = basename(process.argv[1] ?? 'experimento').replace(/\.ts$/, '');
  const now = new Date();
  // Data e hora locais no nome, ex.: 02_ga_2026-11-03_14-05-09.txt
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const file = `results/${script}_${stamp}.txt`;
  mkdirSync('results', { recursive: true });
  const args = process.argv.slice(2).join(' ') || '(padrão)';
  appendFileSync(file, `# ${script}  ${now.toISOString()}  argumentos: ${args}\n\n`);

  const original = console.log.bind(console);
  console.log = (...xs: unknown[]) => {
    original(...xs);
    appendFileSync(file, format(...xs) + '\n'); // `format` formata igual ao console.log
  };
  // Avisa onde ficou salvo, inclusive se o script terminar com process.exit().
  process.on('exit', () => original(`\n(saída salva em ${file})`));
}
