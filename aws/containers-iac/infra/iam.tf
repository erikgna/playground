# Permissões (quem pode fazer o quê na AWS).

locals {
  assume_ecs_tasks = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

# Permissões que a AWS usa para LIGAR a tarefa: baixar a imagem, escrever logs e ler senhas.
resource "aws_iam_role" "execucao" {
  name               = "${var.nome}-execucao"
  assume_role_policy = local.assume_ecs_tasks
}

resource "aws_iam_role_policy_attachment" "execucao" {
  role       = aws_iam_role.execucao.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# Pode ler só as duas senhas que precisa (banco e fila), nenhuma outra.
resource "aws_iam_role_policy" "execucao_segredos" {
  name = "segredos"
  role = aws_iam_role.execucao.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "secretsmanager:GetSecretValue"
      Resource = [aws_db_instance.principal.master_user_secret[0].secret_arn, aws_secretsmanager_secret.mq.arn]
    }]
  })
}

# Permissões do PROGRAMA em si, enquanto roda. Hoje estão vazias.
resource "aws_iam_role" "tarefa" {
  for_each           = local.tarefas
  name               = "${var.nome}-${each.key}"
  assume_role_policy = local.assume_ecs_tasks
}
