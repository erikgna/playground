# Setup da máquina de desenvolvimento

## Node
Uso o fnm para trocar versões do Node por projeto. Cada projeto tem um arquivo .node-version, e o fnm troca sozinho ao entrar na pasta.

## Git
Commits assinados com chave SSH. O alias `git lg` mostra o log em grafo de uma linha por commit.

## Banco local
Postgres roda no Docker na porta 5433, para não conflitar com uma instalação antiga na 5432. A extensão pgvector já vem na imagem pgvector/pgvector:pg17.
