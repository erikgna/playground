#!/usr/bin/env bash
# Experimento 01: compara 3 receitas de imagem (ingênua, alpine, distroless).
# Mede tamanho, usuário, se tem terminal e se o cache funciona.
set -euo pipefail
cd "$(dirname "$0")/../app"

build() {
  local inicio=$SECONDS
  docker build -q -f "$1" -t "notif:$2" . > /dev/null
  echo $((SECONDS - inicio))
}

inspecionar() {
  local tag=$1
  local tamanho camadas usuario
  tamanho=$(docker image inspect "notif:$tag" --format '{{.Size}}')
  camadas=$(docker image inspect "notif:$tag" --format '{{len .RootFS.Layers}}')
  usuario=$(docker image inspect "notif:$tag" --format '{{.Config.User}}')
  local shell="nao"
  docker run --rm --entrypoint /bin/sh "notif:$tag" -c true > /dev/null 2>&1 && shell="sim"
  local lixo
  lixo=$(docker run --rm --entrypoint /bin/sh "notif:$tag" -c 'ls -A /app | tr "\n" " "' 2>/dev/null || echo "-")
  local disco
  disco=$(docker image ls "notif:$tag" --format '{{.Size}}')
  printf '%-12s comprimida=%4s MB  disco=%-7s camadas=%-3s usuario=%-6s shell=%-4s /app: %s\n' "$tag" $((tamanho / 1000000)) "$disco" "$camadas" "${usuario:-root}" "$shell" "$lixo"
}

# Monta as 3 imagens do zero e mede o tempo.
echo "=== build frio (sem cache) ==="
docker builder prune -af > /dev/null
for v in ingenuo:Dockerfile.ingenuo alpine:Dockerfile distroless:Dockerfile.distroless; do
  printf '%-12s %ss\n' "${v%%:*}" "$(build "${v#*:}" "${v%%:*}")"
done

echo
echo "=== imagens ==="
for t in ingenuo alpine distroless; do inspecionar "$t"; done

echo
echo "=== o que o build ingenuo levou para dentro ==="
docker run --rm notif:ingenuo sh -c 'ls -A /app; du -sh /app/node_modules'

echo
# Cria um arquivo novo e monta de novo: o npm install foi refeito ou veio do cache?
echo "=== rebuild depois de adicionar um arquivo de codigo ==="
echo "export const x = 1" > novo.js
for v in ingenuo:Dockerfile.ingenuo alpine:Dockerfile distroless:Dockerfile.distroless; do
  inicio=$SECONDS
  saida=$(docker build --progress=plain -f "${v#*:}" -t "notif:${v%%:*}" . 2>&1)
  passo=$(grep -oE '^#[0-9]+ \[[^]]*\] RUN npm' <<< "$saida" | head -1 | cut -d' ' -f1)
  npm="reexecutou"
  grep -q "^$passo CACHED" <<< "$saida" && npm="cache"
  printf '%-12s %ss  npm install: %s\n' "${v%%:*}" $((SECONDS - inicio)) "$npm"
done
rm novo.js

