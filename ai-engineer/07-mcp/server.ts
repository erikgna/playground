// =============================================================================
// server.ts — Tópico 7: MCP (Model Context Protocol)
//
// Nos tópicos 3 a 6, as ferramentas viviam DENTRO do nosso app. Só ele usava.
// Aqui elas viram um servidor MCP: qualquer app que fala MCP (Claude Code,
// Claude Desktop, sua IDE...) pode usar, sem escrever nada de novo.
//
//   host (Claude Code) ── cliente MCP ──(stdio ou HTTP)── ESTE servidor ── notas/
//
// O servidor oferece três coisas:
//   tools      → o MODELO decide chamar     (listar_notas, ler_nota, adicionar_nota)
//   resources  → o USUÁRIO/app escolhe ler  (nota://{nome})
//   prompts    → o USUÁRIO escolhe usar     (/pendencias)
//
//   npm start            # stdio: o host abre este processo e conversa por stdin/stdout
//   npm run http         # HTTP: fica escutando em http://127.0.0.1:3333/mcp
//   npm run inspector    # abre o MCP Inspector no navegador para testar na mão
//
//   # conecta no Claude Code (caminhos absolutos: o Claude Code roda de outra pasta)
//   claude mcp add notas -- "$(pwd)/node_modules/.bin/tsx" "$(pwd)/server.ts"
// =============================================================================

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// Caminho relativo a ESTE arquivo, não à pasta atual: o host abre o servidor
// a partir de qualquer pasta, e "notas/" apontaria para o lugar errado.
const NOTES_DIR = fileURLToPath(new URL("./notas/", import.meta.url));
const PORT = 3333;

// IMPORTANTE no modo stdio: stdout é o canal do protocolo. Um console.log ali
// corrompe as mensagens. Todo log vai para stderr.
const log = (...args: unknown[]) => console.error("[notas]", ...args);

// --- 0. Os dados ---------------------------------------------------------------
// As mesmas notas do tópico 6. Criadas na primeira execução.
const SEED: Record<string, string> = {
  "reuniao-2026-11-09.md":
    "# Reunião segunda 09/11\n\n" +
    "- Ana vai revisar o PR do login até sexta (13/11).\n" +
    "- Bruno precisa atualizar a doc da API. Sem prazo.\n" +
    "- Decidido: congelar deploys durante a Black Friday.\n",
  "reuniao-2026-11-11.md":
    "# Reunião quarta 11/11\n\n" +
    "- PR do login: Ana já revisou e aprovou. Resolvido.\n" +
    "- Carla vai configurar o alerta de erro 500 até 18/11.\n" +
    "- Bruno pediu ajuda com a doc da API; Carla ajuda na semana que vem.\n",
  "bugs.md":
    "# Bugs\n\n" +
    "- BUG-12 checkout lento no mobile, responsável: Bruno, prazo 20/11\n" +
    "- BUG-13 botão de logout some no Safari, responsável: ninguém ainda\n" +
    "- BUG-09 (fechado) erro de fuso no relatório\n",
};
if (!existsSync(NOTES_DIR)) {
  mkdirSync(NOTES_DIR);
  for (const [name, text] of Object.entries(SEED)) writeFileSync(join(NOTES_DIR, name), text);
  log(`pasta notas/ criada com ${Object.keys(SEED).length} notas de exemplo`);
}

const listNotes = () => readdirSync(NOTES_DIR).filter((f) => f.endsWith(".md")).sort();

// Só aceita um nome simples ("bugs.md"). Bloqueia "../" e caminhos absolutos:
// quem chama é um modelo, e o modelo pode ter sido enganado (tópico 3).
function notePath(name: string): string {
  if (basename(name) !== name || !name.endsWith(".md")) throw new Error(`Nome inválido: "${name}". Use só o nome do arquivo, terminando em .md. Ex.: bugs.md`);
  return join(NOTES_DIR, name);
}

// No MCP, erro de ferramenta também é resposta (isError), igual ao is_error do tópico 3.
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const error = (t: string) => ({ ...text(t), isError: true });

// --- 1. Montando o servidor ----------------------------------------------------
// Uma função, porque no modo HTTP criamos um servidor novo por requisição.
function buildServer(): McpServer {
  const server = new McpServer({ name: "notas", version: "1.0.0" });

  // --- 1a. Tools: o modelo decide quando chamar -----------------------------------
  // Mesma ideia do tópico 3: nome, descrição e o que recebe. O schema vem do zod.
  // `annotations` são dicas para o host (ex.: pode rodar sem pedir confirmação?).
  server.registerTool(
    "listar_notas",
    {
      description: "Lista os nomes das notas da equipe (reuniões, bugs). Use primeiro, para saber o que existe.",
      annotations: { readOnlyHint: true },
    },
    async () => text(listNotes().join("\n") || "(nenhuma nota)"),
  );

  server.registerTool(
    "ler_nota",
    {
      description: "Lê o conteúdo completo de uma nota da equipe. Leia antes de citar o conteúdo; não invente.",
      inputSchema: { nome: z.string().describe("Nome da nota, como aparece em listar_notas. Ex.: bugs.md") },
      annotations: { readOnlyHint: true },
    },
    async ({ nome }) => {
      try {
        const file = notePath(nome);
        if (!existsSync(file)) return error(`A nota "${nome}" não existe. Use listar_notas para ver os nomes.`);
        return text(readFileSync(file, "utf8"));
      } catch (e) {
        return error((e as Error).message);
      }
    },
  );

  // Poder mínimo: só CRIA notas novas. Não sobrescreve nem apaga.
  server.registerTool(
    "adicionar_nota",
    {
      description: "Cria uma nota NOVA da equipe. Não altera notas existentes: se o nome já existir, devolve erro.",
      inputSchema: {
        nome: z.string().describe("Nome da nota nova, terminando em .md. Ex.: retro-2026-11-13.md"),
        conteudo: z.string().describe("Texto completo da nota, em Markdown."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ nome, conteudo }) => {
      try {
        const file = notePath(nome);
        if (existsSync(file)) return error(`A nota "${nome}" já existe. Escolha outro nome.`);
        writeFileSync(file, conteudo);
        log(`nota criada: ${nome}`);
        return text(`ok: ${nome} criada (${conteudo.length} caracteres)`);
      } catch (e) {
        return error((e as Error).message);
      }
    },
  );

  // --- 1b. Resources: dados que o usuário/app escolhe colocar no contexto ----------
  // Cada nota vira um endereço "nota://bugs.md". O host mostra a lista e o
  // USUÁRIO escolhe qual anexar (no Claude Code: @notas:nota://bugs.md).
  // Diferente da tool: aqui o modelo não decide nada.
  server.registerResource(
    "nota",
    new ResourceTemplate("nota://{nome}", {
      list: async () => ({
        resources: listNotes().map((n) => ({ uri: `nota://${n}`, name: n, mimeType: "text/markdown" })),
      }),
    }),
    { description: "Uma nota da equipe, em Markdown.", mimeType: "text/markdown" },
    async (uri, { nome }) => {
      const file = notePath(String(nome));
      if (!existsSync(file)) throw new Error(`A nota "${nome}" não existe.`);
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: readFileSync(file, "utf8") }] };
    },
  );

  // --- 1c. Prompts: modelos de pedido prontos, que o usuário dispara ---------------
  // No Claude Code vira um comando: /mcp__notas__pendencias
  // O servidor só devolve o TEXTO do pedido. Quem executa é o modelo do host.
  server.registerPrompt(
    "pendencias",
    {
      description: "Monta a lista de tarefas em aberto da equipe a partir das notas.",
      argsSchema: { responsavel: z.string().optional().describe("Filtrar por uma pessoa. Ex.: Bruno") },
    },
    ({ responsavel }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              "Use as ferramentas listar_notas e ler_nota para ler TODAS as notas da equipe. " +
              "Depois liste as tarefas que AINDA estão em aberto: o que é, responsável e prazo (ou 'sem prazo'). " +
              "Ignore o que já foi resolvido ou fechado." +
              (responsavel ? ` Mostre só as tarefas de ${responsavel}.` : ""),
          },
        },
      ],
    }),
  );

  return server;
}

// --- 2. Transporte: como o host conversa com o servidor ---------------------------
if (process.argv.includes("--http")) {
  // Remoto (HTTP): o servidor fica rodando sozinho; vários clientes podem conectar.
  // Modo "stateless": cada requisição ganha um servidor novo, sem sessão guardada.
  // Escuta só em 127.0.0.1. Para expor na rede de verdade, precisaria de autenticação.
  createServer(async (req, res) => {
    if (req.url !== "/mcp") return res.writeHead(404).end("use /mcp");
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }).listen(PORT, "127.0.0.1", () => log(`HTTP em http://127.0.0.1:${PORT}/mcp`));
} else {
  // Local (stdio): o host abre este processo e conversa por stdin/stdout.
  // Morre junto com o host. É o jeito mais simples e o mais comum.
  await buildServer().connect(new StdioServerTransport());
  log(`stdio pronto, notas em ${NOTES_DIR}`);
}
