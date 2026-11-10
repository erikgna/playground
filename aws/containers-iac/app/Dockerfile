# Receita usada de verdade: base pequena (alpine), sem lixo, sem root.

# Etapa 1: instala só as dependências.
# Copiamos primeiro só a lista de pacotes. Assim, mudar o código não reinstala tudo.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Etapa 2: a imagem final. Leva só o necessário.
FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json *.js ./
COPY sql ./sql
# Não roda como administrador (root).
USER node
EXPOSE 3000
# Forma de lista: o node recebe direto o aviso de parada (SIGTERM).
# Os outros programas trocam esse comando (ex.: node worker.js).
CMD ["node", "api.js"]
