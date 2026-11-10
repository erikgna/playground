#!/usr/bin/env bash
# Experimento 02: o programa recebe o aviso de parada (SIGTERM)?
# Testa vários jeitos de iniciar o programa, em alpine e em Debian.
set -euo pipefail
cd "$(dirname "$0")"
IMAGEM=notif:alpine

# Liga o servidor de teste de um jeito, pede para ele parar e mede:
# quanto tempo levou, se ouviu o aviso e se terminou a limpeza.
variante() {
  local nome=$1 handler=$2
  shift 2
  docker rm -f sinal > /dev/null 2>&1 || true
  docker run -d --name sinal -e HANDLER="$handler" -e LIMPEZA_MS=2000 -v "$PWD/sinal:/x" -w /x "$@" > /dev/null
  until docker logs sinal 2>&1 | grep -q ouvindo; do sleep 0.2; done
  local arvore
  arvore=$(docker exec sinal sh -c 'for p in /proc/[0-9]*; do printf "%s:%s, " "${p#/proc/}" "$(tr "\0" " " < $p/cmdline | cut -c1-20)"; done')
  local inicio fim
  inicio=$(date +%s%N)
  docker stop -t 10 sinal > /dev/null
  fim=$(date +%s%N)
  local codigo
  codigo=$(docker inspect sinal --format '{{.State.ExitCode}}')
  local recebeu="nao"
  docker logs sinal 2>&1 | grep -q 'SIGTERM recebido' && recebeu="sim"
  local terminou="nao"
  docker cp sinal:/tmp/terminou - > /dev/null 2>&1 && terminou="sim"
  printf '%-38s stop=%5sms exit=%-4s handler_rodou=%-4s limpeza_terminou=%-4s processos: %s\n' "$nome" $(((fim - inicio) / 1000000)) "$codigo" "$recebeu" "$terminou" "${arvore%, *}"
}

variante "exec form, sem handler"            ""  "$IMAGEM" node sinal.js
variante "exec form, com handler"            1   "$IMAGEM" node sinal.js
variante "shell form, com handler"           1   "$IMAGEM" sh -c "node sinal.js"
variante "shell form + &&, com handler"      1   "$IMAGEM" sh -c "cd /x && node sinal.js"
variante "npm start, com handler"            1   "$IMAGEM" npm start
variante "--init (tini), sem handler"        ""  --init "$IMAGEM" node sinal.js
variante "--init (tini), com handler"        1   --init "$IMAGEM" node sinal.js
variante "debian: shell form, com handler"      1   notif:ingenuo sh -c "node sinal.js"
variante "debian: shell form + &&, com handler" 1   notif:ingenuo sh -c "cd /x && node sinal.js"
variante "debian: npm start, com handler"       1   notif:ingenuo npm start
docker rm -f sinal > /dev/null
