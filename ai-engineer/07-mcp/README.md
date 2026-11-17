# 07-mcp

Exemplo do tópico 7 ([MCP](../07-mcp.md)): as ferramentas de notas dos tópicos anteriores viram um servidor MCP, que qualquer host (Claude Code, Claude Desktop, IDEs) consegue usar.

```sh
npm install
npm run inspector                    # testa na mão, no navegador
npm run http                         # servidor remoto em http://127.0.0.1:3333/mcp

# conecta no Claude Code (rode dentro desta pasta)
claude mcp add notas -- "$(pwd)/node_modules/.bin/tsx" "$(pwd)/server.ts"
claude mcp remove notas              # desconecta
```

Não precisa de `ANTHROPIC_API_KEY`: quem chama o modelo é o host, não o servidor.
