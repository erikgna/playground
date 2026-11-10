# Funções usadas pelos experimentos 03 e 04.

API=http://localhost:3100

# Roda um comando SQL no banco.
sql() {
  docker compose exec -T postgres psql -U postgres -d notificacoes -tAc "$1"
}

# Manda N pedidos para a API e conta as respostas (ex.: "202 x20").
enviar() {
  local prefixo=$1 n=$2 codigos=""
  for i in $(seq 1 "$n"); do
    codigos+="$(curl -s -o /dev/null -w '%{http_code}' -XPOST "$API/v1/notifications" \
      -H "Idempotency-Key: $prefixo-$i" -d '{"destinatario":"a@b.c","mensagem":"oi"}') "
  done
  echo "$codigos" | tr ' ' '\n' | grep -v '^$' | sort | uniq -c | awk '{printf "%s x%s  ", $2, $1}'
}

# Devolve só o código HTTP de um endereço da API.
status() {
  curl -s -o /dev/null -w '%{http_code}' "$API$1" || true
}

# Mostra uma foto do sistema: health checks, pendentes, entregues e estado dos containers.
estado() {
  printf 'live=%s ready=%s outbox_pendente=%s entregues=%s  ' "$(status /health/live)" "$(status /health/ready)" \
    "$(sql "SELECT count(*) FROM outbox WHERE published_at IS NULL" 2>/dev/null || echo '?')" \
    "$(sql "SELECT count(*) FROM notifications WHERE status = 'delivered'" 2>/dev/null || echo '?')"
  docker compose ps -a --format '{{.Service}}={{.State}}' dispatcher worker | tr '\n' ' '
  echo
}

# Espera até N notificações serem entregues (no máximo 60 s).
aguardar_entregues() {
  local alvo=$1 limite=$((SECONDS + 60))
  until [ "$(sql "SELECT count(*) FROM notifications WHERE status = 'delivered'")" -ge "$alvo" ] || [ $SECONDS -gt $limite ]; do sleep 0.5; done
}

# Limpa a fila e o banco para começar do zero.
resetar() {
  docker compose exec -T rabbitmq rabbitmqctl purge_queue -q delivery.email > /dev/null 2>&1 || true
  sql "TRUNCATE outbox, notifications" > /dev/null
}

# Quantas mensagens estão na fila (o RabbitMQ atualiza esse número com atraso).
fila() {
  docker compose exec -T rabbitmq rabbitmqctl list_queues -q name messages_ready messages_unacknowledged \
    | awk '$1 == "delivery.email" {printf "fila: prontas=%s sem_ack=%s", $2, $3}'
}

# Quantas notificações já foram entregues.
entregues() {
  sql "SELECT count(*) FROM notifications WHERE status = 'delivered'"
}

aguardar_fila_vazia() {
  until [ "$(fila)" = "fila: prontas=0 sem_ack=0" ]; do sleep 0.5; done
}
