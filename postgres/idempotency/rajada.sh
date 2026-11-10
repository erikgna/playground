#!/usr/bin/env bash
# =====================================================================
# rajada.sh - 10 pedidos IGUAIS ao mesmo tempo, nas 3 versoes
# =====================================================================
#
# Simula um cliente que clica 10 vezes em "Pagar R$ 100",
# sempre com a MESMA chave.
#
# Para cada versao:
#   1. Reseta o banco (saldo da Ana = 1000).
#   2. Manda os 10 pedidos juntos.
#   3. Mostra quantos pagamentos foram criados e o saldo final.
#
# Certo: 1 pagamento, saldo 900.
#
# Rode na pasta postgres/idempotency:
#   ./rajada.sh
# =====================================================================

set -euo pipefail

CONTAINER=pg-idempotency
VEZES=10

# Atalho para rodar SQL. -tA deixa a saida limpa.
sql() {
    docker exec "$CONTAINER" psql -U postgres -d loja -tA -c "$1"
}

rodar() {
    local titulo="$1"
    local chamada="$2"

    docker exec "$CONTAINER" psql -U postgres -d loja -q -f /sql/01_setup.sql > /dev/null

    echo
    echo "=== $titulo ==="
    echo "chamada: $chamada  (x$VEZES em paralelo)"
    echo "respostas:"

    # "&" roda em segundo plano: os 10 saem juntos.
    # "wait" espera todos terminarem.
    for _ in $(seq "$VEZES"); do
        sql "SELECT $chamada" | sed 's/^/  /' &
    done
    wait

    echo "pagamentos criados: $(sql 'SELECT count(*) FROM pagamentos')"
    echo "saldo final da Ana: $(sql 'SELECT saldo FROM contas WHERE id = 1')"
}

rodar "VERSAO 1: sem chave" \
      "cobrar_sem_chave(1, 100)"

rodar "VERSAO 2: verifica antes de inserir" \
      "cobrar_verificando_antes('pedido-x', 1, 100)"

rodar "VERSAO 3: chave unica" \
      "cobrar('pedido-x', 1, 100)"
