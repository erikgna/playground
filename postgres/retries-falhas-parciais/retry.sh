#!/usr/bin/env bash
# =====================================================================
# retry.sh - Um app que tenta de novo, numa rede que falha
# =====================================================================
#
# Este script e o APP chamando a API de cobranca.
# No meio existe uma "rede" que pode:
#
#   ida   -> o pedido se perdeu. O servidor nao recebeu. App ve: timeout.
#   volta -> o servidor cobrou, mas a resposta se perdeu. App ve: timeout.
#   503   -> o servidor estava ocupado e recusou.
#   ok    -> tudo certo.
#
# O ponto principal:
#   "ida" e "volta" parecem IGUAIS para o app. Ele nao sabe se cobrou.
#   Por isso so e seguro repetir se a operacao for idempotente.
#
# Cada cenario segue um roteiro fixo (ex.: volta ida ok).
#
# Rode na pasta postgres/retries-falhas-parciais:
#   ./retry.sh
# =====================================================================

set -euo pipefail

CONTAINER=pg-retries
MAX_TENTATIVAS=5
ESPERA_BASE_MS=100
ESPERA_MAX_MS=1000

sql() {
    docker exec "$CONTAINER" psql -U postgres -d loja -tA -c "$1"
}

# ---------------------------------------------------------------------
# rede: entrega (ou nao) o pedido, conforme o roteiro
# ---------------------------------------------------------------------
rede() {
    local falha="$1"
    local chamada="$2"

    case "$falha" in
        ida)
            echo "timeout"
            ;;
        volta)
            sql "SELECT $chamada" > /dev/null
            echo "timeout"
            ;;
        503)
            echo '{"status": 503, "erro": "servidor ocupado"}'
            ;;
        *)
            sql "SELECT $chamada"
            ;;
    esac
}

# ---------------------------------------------------------------------
# deve_repetir: vale a pena tentar de novo?
# ---------------------------------------------------------------------
# Sim: timeout, 5xx, 429 (pode ser passageiro).
# Nao: 4xx (o problema esta no pedido) e sucesso.
deve_repetir() {
    local resposta="$1"
    local status

    [ "$resposta" = "timeout" ] && return 0

    status=$(echo "$resposta" | grep -o '"status": [0-9]*' | grep -o '[0-9]*$')
    [ "$status" -ge 500 ] || [ "$status" -eq 429 ]
}

# ---------------------------------------------------------------------
# esperar: espera que dobra a cada tentativa, com um sorteio
# ---------------------------------------------------------------------
# 100ms, 200ms, 400ms, 800ms, 1000ms (maximo).
# O sorteio (jitter) evita que todos os clientes voltem juntos.
esperar() {
    local tentativa="$1"
    local ms=$(( ESPERA_BASE_MS * (1 << (tentativa - 1)) ))
    [ "$ms" -gt "$ESPERA_MAX_MS" ] && ms=$ESPERA_MAX_MS
    local metade=$(( ms / 2 ))
    local sorteado=$(( metade + RANDOM % (metade + 1) ))

    echo "      espera ${sorteado}ms (backoff ${ms}ms + jitter)"
    sleep "$(awk "BEGIN { print $sorteado / 1000 }")"
}

# ---------------------------------------------------------------------
# chamar_com_retry: o loop de tentativas
# ---------------------------------------------------------------------
chamar_com_retry() {
    local chamada="$1"
    shift
    local roteiro=("$@")
    local tentativa resposta falha

    for tentativa in $(seq "$MAX_TENTATIVAS"); do
        falha="${roteiro[$((tentativa - 1))]:-ok}"
        resposta=$(rede "$falha" "$chamada")
        echo "  tentativa $tentativa [rede: $falha] -> $resposta"

        if ! deve_repetir "$resposta"; then
            return
        fi

        if [ "$tentativa" -lt "$MAX_TENTATIVAS" ]; then
            esperar "$tentativa"
        fi
    done

    echo "  DESISTIU apos $MAX_TENTATIVAS tentativas."
    echo "  (Proximo passo: mostrar erro ao usuario, ou mandar para uma"
    echo "   dead-letter queue para alguem investigar. Nunca repetir para sempre.)"
}

cenario() {
    local titulo="$1"
    shift

    docker exec "$CONTAINER" psql -U postgres -d loja -q -f /sql/01_setup.sql > /dev/null

    echo
    echo "=== $titulo ==="
    chamar_com_retry "$@"
    echo "  pagamentos criados: $(sql 'SELECT count(*) FROM pagamentos')"
    echo "  saldo final da Ana: $(sql 'SELECT saldo FROM contas WHERE id = 1')"
}

cenario "1. Retry SEM chave de idempotencia (rede: volta, ida, ok)" \
        "cobrar_sem_chave(1, 100)" volta ida ok

cenario "2. Retry COM chave de idempotencia (rede: volta, ida, ok)" \
        "cobrar('pedido-1', 1, 100)" volta ida ok

cenario "3. Erro permanente: saldo insuficiente (rede: ok)" \
        "cobrar('pedido-2', 1, 5000)" ok

cenario "4. Servidor fora do ar o tempo todo (rede: 503 x5)" \
        "cobrar('pedido-3', 1, 100)" 503 503 503 503 503
