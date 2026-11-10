#!/usr/bin/env bash
# Experimento 05: confere a infraestrutura sem conta na AWS.
# Usa senhas falsas, lista o que seria criado, roda os testes e testa os próprios testes.
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_ACCESS_KEY_ID=fake AWS_SECRET_ACCESS_KEY=fake

plano() {
  ./tf.sh plan -input=false -var offline=true -var imagem_tag=v1.0.0 "$@" -out plan.bin > /dev/null
  ./tf.sh show -json plan.bin
}

echo "=== init / fmt / validate ==="
./tf.sh init -input=false > /dev/null
./tf.sh fmt -check -recursive && echo "fmt ok"
./tf.sh validate

echo
echo "=== plan offline (credenciais falsas, nenhuma chamada a AWS) ==="
plano | jq -r '[.resource_changes[] | .type] | group_by(.) | map("\(length)  \(.[0])") | .[]' | sort -rn
echo "total: $(plano | jq '.resource_changes | length')"

echo
echo "=== o que muda com nat_por_az=true ==="
plano -var nat_por_az=true | jq -r '.resource_changes[] | select(.type == "aws_nat_gateway" or .type == "aws_eip") | .address'

echo
echo "=== imagem_tag=latest ==="
./tf.sh plan -input=false -var offline=true -var imagem_tag=latest 2>&1 | grep -E 'Invalid value|imagem_tag deve' || true

echo
echo "=== testes (mock_provider) ==="
./tf.sh test 2>&1 | grep -E 'run "|Success|Failure'

# Estraga um arquivo de propósito, roda os testes e mostra qual teste pegou o erro.
# Depois desfaz a mudança.
mutar() {
  local nome=$1 arquivo=$2 de=$3 para=$4
  cp "infra/$arquivo" "infra/$arquivo.orig"
  sed "s|$de|$para|" "infra/$arquivo.orig" > "infra/$arquivo"
  if cmp -s "infra/$arquivo" "infra/$arquivo.orig"; then
    echo "$nome: mutacao nao aplicou"
  else
    printf '%-48s -> %s\n' "$nome" "$(./tf.sh test 2>&1 | grep -E '\.\.\. fail$' | grep -oE '"[a-z_]+"' | tr '\n' ' ')"
  fi
  mv "infra/$arquivo.orig" "infra/$arquivo"
}

echo
echo "=== mutacoes: cada uma precisa derrubar ao menos um teste ==="
mutar "API passa a alcancar o broker" security.tf 'referenced_security_group_id = aws_security_group.workers.id' 'referenced_security_group_id = aws_security_group.api.id'
mutar "senha do PG vai para environment" ecs.tf '{ name = "PGDATABASE"' '{ name = "PGPASSWORD", value = "x" }, { name = "PGDATABASE"'
mutar "ALB checa liveness" alb.tf '"/health/ready"' '"/health/live"'
mutar "RDS publico" data.tf 'publicly_accessible         = false' 'publicly_accessible         = true'
mutar "rollback desligado" ecs.tf 'rollback = true' 'rollback = false'
mutar "role de execucao le qualquer segredo" iam.tf 'Resource = \[aws_db_instance.principal.master_user_secret\[0\].secret_arn, aws_secretsmanager_secret.mq.arn\]' 'Resource = "*"'
rm -f infra/plan.bin
