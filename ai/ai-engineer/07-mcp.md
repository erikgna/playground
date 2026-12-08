# 7. MCP: ferramentas que qualquer app consegue usar

Pré-requisitos: tópicos [3](03-tool-function-calling.md) e [6](06-agents.md). Código do tópico: [`07-mcp/server.ts`](07-mcp/server.ts)

## A ideia em uma frase

Até aqui, as ferramentas viviam **dentro** do seu app. Se o Claude Code, sua IDE ou outro app quisesse usar, você teria que reescrever tudo em cada um. **MCP (Model Context Protocol)** é um padrão para escrever a ferramenta **uma vez**, como um servidor, e **qualquer app que fala MCP** consegue usar.

> Analogia: é o USB-C das ferramentas de IA. Antes, cada aparelho tinha seu cabo. Agora, um cabo serve em tudo que tem a porta.

```
 ┌──────────── host (Claude Code) ────────────┐
 │  modelo  ←→  cliente MCP                   │
 └──────────────────┬─────────────────────────┘
                    │  stdio (local) ou HTTP (remoto)
          ┌─────────┴─────────┐
          │  servidor MCP     │ ← você escreve isto
          │  (server.ts)      │
          └─────────┬─────────┘
                    │
                  notas/
```

**O que não muda:** o ciclo do tópico 3 continua igual. O modelo pede, alguém executa, o resultado volta. A diferença é que quem executa agora é um processo separado, falando um protocolo padrão.

---

## 7.1 Os três papéis

| Papel | Quem é | O que faz |
|---|---|---|
| **Host** | Claude Code, Claude Desktop, sua IDE | O app que o usuário usa. Tem o modelo e decide o que fazer. |
| **Cliente** | Uma peça dentro do host | Conversa com **um** servidor. Um host com 3 servidores tem 3 clientes. |
| **Servidor** | O seu `server.ts` | Oferece ferramentas e dados. **Não chama o modelo.** |

Um detalhe que confunde no começo: **o servidor não precisa de `ANTHROPIC_API_KEY`**. Ele não fala com modelo nenhum. Só responde quando o cliente pede ("quais ferramentas você tem?", "execute `ler_nota`").

---

## 7.2 O que um servidor oferece

A diferença entre os três tipos é **quem decide usar**:

| Tipo | Quem decide | Para quê | No exemplo |
|---|---|---|---|
| **Tools** | O **modelo** | Fazer coisas, buscar dados na hora | `listar_notas`, `ler_nota`, `adicionar_nota` |
| **Resources** | O **usuário** ou o app | Colocar um dado no contexto | `nota://bugs.md` |
| **Prompts** | O **usuário** | Um pedido pronto, reutilizável | `/pendencias` |

### Tools

São as ferramentas do tópico 3, com o mesmo formato: nome, descrição e o que recebe. Tudo que você aprendeu vale aqui: **a descrição é o que importa**, erro vira resposta (`isError: true`) e poder mínimo.

Novidade: **annotations**, dicas para o host. `readOnlyHint: true` diz "esta ferramenta só lê". O host pode usar isso para não pedir confirmação. São dicas, não garantia: a segurança de verdade continua no seu código.

### Resources

Dados com um endereço (`nota://bugs.md`). A diferença para uma tool `ler_nota`:

- **Tool:** o modelo decide sozinho que precisa ler a nota.
- **Resource:** **você** escolhe a nota e anexa à conversa. No Claude Code: `@notas:nota://bugs.md`.

Lembra do tópico 5 ("colocar sempre" vs "deixar atrás de uma ferramenta")? É a mesma escolha: resource é o usuário colocando no contexto; tool é o modelo buscando quando precisar.

### Prompts

Um pedido pronto que o servidor oferece. No Claude Code vira um comando: `/mcp__notas__pendencias Bruno`. O servidor só devolve **o texto do pedido**. Quem executa é o modelo do host.

Útil para coisas que a equipe pede sempre do mesmo jeito.

---

## 7.3 Local (stdio) ou remoto (HTTP)

| | stdio (local) | HTTP (remoto) |
|---|---|---|
| Como funciona | O host abre o servidor como um processo e conversa por stdin/stdout | O servidor fica rodando; o host conecta por uma URL |
| Quem usa | Só você, na sua máquina | Várias pessoas, vários apps |
| Morre quando | O host fecha | Você desliga |
| Acessa | Seus arquivos, com suas permissões | O que estiver no servidor |
| Segurança | Simples: é a sua máquina | Precisa de autenticação (OAuth) para expor na rede |
| Bom para | Ferramentas pessoais, arquivos locais, CLIs | Serviços da empresa, SaaS |

O exemplo faz os dois, com o **mesmo** `buildServer()`. Só o transporte muda. O modo HTTP escuta só em `127.0.0.1`. Abrir para a rede sem autenticação deixaria qualquer um ler e criar notas.

### Duas armadilhas do stdio

1. **Nada de `console.log`.** No stdio, o stdout é o canal do protocolo. Um `console.log` no meio quebra as mensagens. Use `console.error` (vai para o stderr).
2. **Caminhos relativos quebram.** O host abre o servidor a partir de **outra pasta**. `"./notas"` apontaria para o lugar errado. O exemplo usa `import.meta.url` para achar a pasta do próprio arquivo. Pelo mesmo motivo, o comando `claude mcp add` usa caminhos absolutos.

---

## 7.4 Segurança: você está dando poder a um modelo

Conectar um servidor MCP é dar ferramentas ao modelo do host. Tudo do tópico 3 vale, e mais um pouco:

- **Valide no servidor.** `notePath()` recusa `../package.json`. O modelo pode ter lido um texto malicioso que pediu isso.
- **Poder mínimo.** `adicionar_nota` só cria; não sobrescreve nem apaga.
- **Servidor de terceiros = código de terceiros.** Um servidor stdio roda na sua máquina, com as suas permissões. Só instale o que você confia, como faria com qualquer pacote.
- **Descrições também são texto que o modelo lê.** Um servidor mal-intencionado pode colocar instruções escondidas na descrição de uma tool. (Mais no tópico 8.)

---

## 7.5 Quando vale fazer um servidor MCP?

- **Vale:** a ferramenta vai ser usada em **mais de um** lugar (Claude Code + seu app + a IDE do colega), ou você quer dar ao Claude Code acesso a um sistema seu.
- **Não vale:** a ferramenta só existe dentro de um app. Uma função comum, como no tópico 3, é mais simples e mais rápida.

A API da Anthropic também consegue conectar direto num servidor MCP **remoto** (o *MCP connector*), sem você escrever o cliente. Mas só funciona com HTTP: um servidor stdio na sua máquina não é alcançável pela API.

---

## Rodando o código

```sh
cd 07-mcp
npm install
```

**1. Testar na mão, sem modelo nenhum (MCP Inspector):**

```sh
npm run inspector
```

Abre uma página no navegador. Clique em *Connect*. Nas abas *Tools*, *Resources* e *Prompts* dá para listar e chamar tudo. É o jeito mais rápido de ver se o servidor funciona antes de envolver um modelo.

**2. Conectar no Claude Code (stdio):**

```sh
# dentro de 07-mcp/
claude mcp add notas -- "$(pwd)/node_modules/.bin/tsx" "$(pwd)/server.ts"
claude                                   # abre o Claude Code
```

Dentro do Claude Code:

```
/mcp                                     → mostra "notas" conectado
quais bugs estão sem responsável?        → o modelo chama mcp__notas__ler_nota
resuma @notas:nota://bugs.md             → você anexa a nota (resource)
/mcp__notas__pendencias Bruno            → usa o prompt pronto
```

Para desconectar: `claude mcp remove notas`.

**3. Remoto (HTTP):**

```sh
npm run http                             # num terminal, deixe rodando
claude mcp add --transport http notas-http http://127.0.0.1:3333/mcp
```

Na primeira execução, o servidor cria `notas/` com as mesmas notas do tópico 6.

## Experimente

1. No Inspector, chame `ler_nota` com `../package.json`. O que volta?
2. No Claude Code, peça "crie uma nota com a retro de hoje". Ele pede sua confirmação antes de chamar `adicionar_nota`? E antes de `ler_nota`?
3. Coloque um `console.log("oi")` dentro de `ler_nota` e chame pelo Claude Code. O que acontece com a conexão?
4. Troque a descrição de `ler_nota` por `"Lê."`. O modelo ainda usa a ferramenta na hora certa?
5. Pergunte a mesma coisa de dois jeitos: deixando o modelo usar a tool, e anexando a nota com `@`. Qual gastou menos passos?

## Resumo

- **MCP** = um padrão para escrever a ferramenta uma vez e usar em qualquer app.
- **Host** usa o modelo, **cliente** conversa com o servidor, **servidor** oferece as coisas e não chama modelo.
- **Tools**: o modelo decide. **Resources**: o usuário anexa. **Prompts**: pedidos prontos que o usuário dispara.
- **stdio** = local e simples. **HTTP** = remoto, compartilhado, precisa de autenticação.
- No stdio: **nada no stdout** e **caminhos absolutos**.
- Tudo do tópico 3 continua valendo: **boa descrição, erro como resposta, poder mínimo**.
