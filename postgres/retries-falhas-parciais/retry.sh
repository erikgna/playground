#!/usr/bin/env bash
# =====================================================================
# retry.sh  -  Um cliente com retry, numa rede que falha
# =====================================================================
#
# Este script faz o papel do APP DO CLIENTE chamando a API de cobranca.
# Entre o cliente e a API existe uma "rede" que falha de 3 jeitos:
#
#   ida    -> a requisicao se perdeu no caminho. O servidor NUNCA
#             recebeu. O cliente ve: timeout.
#   volta  -> o servidor RECEBEU, COBROU, mas a resposta se perdeu.
#             O cliente ve: timeout.  (o mesmo que "ida"!)
#   503    -> o servidor estava sobrecarregado e recusou.
#   ok     -> tudo certo.
#
# O ponto mais importante da POC inteira:
#   Para o cliente, "ida" e "volta" sao IDENTICOS. Ele so ve timeout.
#   Ele NAO TEM COMO SABER se a cobranca aconteceu.
#   Por isso o retry so e seguro se a operacao for idempotente.
#
# Cada cenario usa um "roteiro" fixo de falhas (ex.: volta ida ok),
# assim o resultado e sempre o mesmo e da para comparar.
#
# Rode da pasta postgres/retries-falhas-parciais:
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
# rede: entrega (ou nao) a chamada ao servidor, conforme o roteiro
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
# deve_repetir: a decisao mais importante de uma politica de retry
# ---------------------------------------------------------------------
# Repete (erro TRANSITORIO, pode dar certo na proxima):
#   timeout, 5xx (servidor com problema), 429 (muitas requisicoes)
# NAO repete (erro PERMANENTE, vai dar o mesmo erro sempre):
#   4xx como 400, 402, 404, 422  -> o problema esta no PEDIDO, nao na rede
# E claro, nao repete sucesso (2xx).
deve_repetir() {
    local resposta="$1"
    local status

    [ "$resposta" = "timeout" ] && return 0

    status=$(echo "$resposta" | grep -o '"status": [0-9]*' | grep -o '[0-9]*$')
    [ "$status" -ge 500 ] || [ "$status" -eq 429 ]
}

# ---------------------------------------------------------------------
# esperar: backoff exponencial com jitter
# ---------------------------------------------------------------------
# Backoff exponencial: cada espera e o DOBRO da anterior
#   100ms, 200ms, 400ms, 800ms, 1000ms (teto)
# Da tempo para o servidor se recuperar, em vez de martelar ele.
#
# Jitter: sorteia um valor entre metade e o total da espera.
# Sem jitter, 1000 clientes que falharam juntos voltam TODOS juntos
# no mesmo milissegundo e derrubam o servidor de novo
# ("thundering herd", a manada).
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
# chamar_com_retry: o loop de retry propriamente dito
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
