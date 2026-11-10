#!/usr/bin/env bash
# Experimento 04: desliga o worker no meio do trabalho, de 3 jeitos.
# Cada entrega leva 3 s (ATRASO_PROVEDOR_MS=3000).
set -euo pipefail
cd "$(dirname "$0")/.."
source experimentos/lib.sh

docker compose stop worker > /dev/null 2>&1
resetar
ATRASO_PROVEDOR_MS=3000 docker compose up -d --force-recreate --wait worker > /dev/null 2>&1
total=0

iniciar_worker() {
  [ "$(docker inspect iac-worker --format '{{.State.Running}}')" = "true" ] && return
  local marca
  marca=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  docker compose start worker > /dev/null 2>&1
  until docker compose logs --since "$marca" worker 2>&1 | grep -q '"iniciado"'; do sleep 0.2; done
}

# Manda 10 pedidos, espera o worker pegar todos e então desliga o worker.
# Depois liga de novo e conta quantas mensagens foram feitas duas vezes.
cenario() {
  local nome=$1 comando=$2
  echo
  echo "=== $nome ==="
  iniciar_worker
  local desde
  desde=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  echo "POST: $(enviar "$nome" 10)"
  total=$((total + 10))
  until [ "$(sql "SELECT count(*) FROM outbox WHERE published_at IS NULL")" = "0" ]; do sleep 0.2; done
  sleep 0.5
  echo "antes:  entregues=$(entregues)"
  local inicio=$SECONDS
  eval "$comando" > /dev/null 2>&1
  echo "depois: entregues=$(entregues)  parada levou $((SECONDS - inicio))s exit=$(docker inspect iac-worker --format '{{.State.ExitCode}}')"
  docker compose logs --since "$desde" worker 2>&1 | grep -oE '"msg":"(drenando|encerrado)"[^}]*' | sed 's/^/  log: /' || true
  iniciar_worker
  aguardar_entregues "$total"
  for _ in 1 2 3 4 5 6 7 8; do sleep 0.5; done
  local logs
  logs=$(docker compose logs --since "$desde" worker 2>&1)
  echo "apos reiniciar: entregues=$(entregues) reentregas=$(grep -c '"reentrega":true' <<< "$logs") sem_efeito=$(grep -c '"efeito":false' <<< "$logs")"
}

cenario "SIGTERM, prazo 10s" "docker compose stop -t 10 worker"
cenario "SIGTERM, prazo 1s" "docker compose stop -t 1 worker"
cenario "SIGKILL direto" "docker compose kill -s SIGKILL worker"

docker compose up -d --force-recreate --wait worker > /dev/null 2>&1
