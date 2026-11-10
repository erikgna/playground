#!/usr/bin/env bash
# =====================================================================
# corrida.sh - 30 pessoas comprando 10 ingressos AO MESMO TEMPO
# =====================================================================
#
# Para cada versao da compra:
#   1. Reseta o banco (10 ingressos).
#   2. Solta 30 compradores juntos.
#   3. Se der "conflito" ou erro de serializacao, o comprador
#      tenta de novo (como uma aplicacao real).
#   4. Mostra o placar.
#
# Certo no final: 10 vendas e estoque 0.
#
# Rode na pasta postgres/race-conditions:
#   ./corrida.sh
# =====================================================================

set -euo pipefail

CONTAINER=pg-race
COMPRADORES=30
INGRESSOS=10
MAX_TENTATIVAS=20

# Cada comprador escreve o resultado num arquivo proprio.
# Assim um nao atrapalha o outro.
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

sql() {
    docker exec "$CONTAINER" psql -U postgres -d shows -tA -c "$1"
}

# Um comprador.
# PGOPTIONS escolhe o nivel de isolamento so para esta conexao.
# "2>&1" junta erro e saida, para vermos o "could not serialize".
comprador() {
    local funcao="$1"
    local n="$2"
    local isolamento="$3"
    local tentativa=1
    local saida

    while true; do
        saida=$(docker exec -e PGOPTIONS="-c default_transaction_isolation=${isolamento// /\\ }" \
            "$CONTAINER" psql -U postgres -d shows -tA \
            -c "SELECT $funcao(1, 'comprador-$n')" 2>&1 || true)

        case "$saida" in
            conflito|*"could not serialize"*)
                if (( tentativa >= MAX_TENTATIVAS )); then
                    echo "desistiu" > "$TMP/$n"
                    return
                fi
                tentativa=$((tentativa + 1))
                ;;
            *)
                echo "$saida" > "$TMP/$n"
                echo "$((tentativa - 1))" > "$TMP/$n.retries"
                return
                ;;
        esac
    done
}

rodar() {
    local titulo="$1"
    local funcao="$2"
    local isolamento="${3:-read committed}"

    docker exec "$CONTAINER" psql -U postgres -d shows -q -f /sql/01_setup.sql > /dev/null
    rm -f "$TMP"/*

    echo
    echo "=== $titulo ==="
    echo "funcao: $funcao | isolamento: $isolamento | $COMPRADORES compradores, $INGRESSOS ingressos"

    # "&" roda em segundo plano: os 30 saem juntos.
    # "wait" espera todos terminarem.
    local inicio=$SECONDS
    for n in $(seq "$COMPRADORES"); do
        comprador "$funcao" "$n" "$isolamento" &
    done
    wait

    # Conta as respostas.
    echo "respostas:"
    cat "$TMP"/[0-9]* 2>/dev/null | grep -v '^[0-9]*$' | sort | uniq -c | sed 's/^/  /'

    local retries
    retries=$(cat "$TMP"/*.retries 2>/dev/null | awk '{s+=$1} END {print s+0}')

    local vendas disponiveis
    vendas=$(sql "SELECT count(*) FROM vendas")
    disponiveis=$(sql "SELECT disponiveis FROM eventos WHERE id = 1")

    echo "retries totais:     $retries"
    echo "tempo:              $((SECONDS - inicio))s"
    echo "vendas no banco:    $vendas"
    echo "estoque final:      $disponiveis"

    if [[ "$vendas" == "$INGRESSOS" && "$disponiveis" == "0" ]]; then
        echo "resultado:          CORRETO"
    else
        echo "resultado:          ERRADO (esperado: $INGRESSOS vendas e estoque 0)"
    fi
}

rodar "VERSAO 1: ingenuo (le, calcula no codigo, grava)" comprar_ingenuo
rodar "VERSAO 2: meio certo (verifica antes, decrementa no banco)" comprar_meio_certo
rodar "VERSAO 3: atomico (regra dentro do UPDATE)" comprar_atomico
rodar "VERSAO 4: pessimista (SELECT ... FOR UPDATE)" comprar_for_update
rodar "VERSAO 5: otimista (coluna versao + retry)" comprar_otimista
rodar "VERSAO 6: ingenuo em SERIALIZABLE + retry" comprar_ingenuo serializable
