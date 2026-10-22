#!/usr/bin/env bash
# =====================================================================
# rajada.sh  -  10 requisicoes IGUAIS ao mesmo tempo, nas 3 versoes
# =====================================================================
#
# Simula um cliente "nervoso": manda a MESMA cobranca de R$ 100,
# com a MESMA chave, 10 vezes em paralelo (como 10 cliques no botao,
# ou 10 retries disparados juntos).
#
# Para cada versao da funcao, o script:
#   1. Reseta o banco (saldo da Ana volta para 1000).
#   2. Dispara 10 chamadas em paralelo.
#   3. Mostra quantos pagamentos foram criados e o saldo final.
#
# Resultado esperado de uma operacao idempotente:
#   1 pagamento, saldo 900.
#
# Rode da pasta postgres/idempotency:
#   ./rajada.sh
# =====================================================================

set -euo pipefail

CONTAINER=pg-idempotency
VEZES=10

# Atalho para rodar SQL no container. -t tira cabecalho, -A tira bordas.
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

    # O "&" no fim joga cada chamada para rodar em segundo plano.
    # Assim as 10 saem praticamente no mesmo instante.
    # "wait" espera todas terminarem antes de seguir.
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
