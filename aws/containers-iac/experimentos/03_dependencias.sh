#!/usr/bin/env bash
# Experimento 03: derruba a fila e depois o banco, e vê o que acontece com a API e os outros programas.
set -euo pipefail
cd "$(dirname "$0")/.."
source experimentos/lib.sh

reinicios() {
  echo "reinicios acumulados: dispatcher=$(docker inspect iac-dispatcher --format '{{.RestartCount}}') worker=$(docker inspect iac-worker --format '{{.RestartCount}}') api=$(docker inspect iac-api --format '{{.RestartCount}}')"
}
docker compose up -d --force-recreate --wait api dispatcher worker > /dev/null 2>&1
resetar

echo "=== normal ==="
echo "POST: $(enviar normal 20)"
aguardar_entregues 20
estado

echo
echo "=== rabbitmq fora ==="
docker compose stop rabbitmq > /dev/null 2>&1
sleep 1
echo "POST: $(enviar sem-broker 20)"
sleep 1
estado
docker compose logs --since 10s dispatcher worker 2>&1 | grep -oE '^[a-z-]+ *\| .*"msg":"[a-z_]+"' | sed -E 's/ *\|.*"msg":/ /' | sort | uniq -c

echo
echo "=== rabbitmq volta ==="
docker compose start rabbitmq > /dev/null 2>&1
inicio=$SECONDS
aguardar_entregues 40
echo "drenou em $((SECONDS - inicio))s"
estado
reinicios

echo
echo "=== postgres fora ==="
docker compose stop postgres > /dev/null 2>&1
sleep 1
echo "POST: $(enviar sem-banco 5)"
printf 'live=%s ready=%s\n' "$(status /health/live)" "$(status /health/ready)"
sleep 7
echo "health do container api: $(docker inspect iac-api --format '{{.State.Health.Status}}')"
reinicios

echo
echo "=== postgres volta ==="
docker compose start postgres > /dev/null 2>&1
until [ "$(status /health/ready)" = "200" ]; do sleep 0.5; done
echo "POST: $(enviar banco-voltou 5)"
aguardar_entregues 45
estado
