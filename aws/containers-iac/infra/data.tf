resource "aws_db_subnet_group" "principal" {
  name       = var.nome
  subnet_ids = aws_subnet.privada[*].id
}

resource "aws_db_instance" "principal" {
  identifier                  = var.nome
  engine                      = "postgres"
  engine_version              = "16"
  instance_class              = var.rds_classe
  allocated_storage           = 20
  max_allocated_storage       = 100
  storage_type                = "gp3"
  storage_encrypted           = true
  db_name                     = "notificacoes"
  username                    = "app"
  manage_master_user_password = true
  multi_az                    = var.rds_multi_az
  db_subnet_group_name        = aws_db_subnet_group.principal.name
  vpc_security_group_ids      = [aws_security_group.rds.id]
  publicly_accessible         = false
  backup_retention_period     = 7
  auto_minor_version_upgrade  = true
  deletion_protection         = var.protecao_exclusao
  skip_final_snapshot         = !var.protecao_exclusao
  final_snapshot_identifier   = var.protecao_exclusao ? "${var.nome}-final" : null
}

resource "random_password" "mq" {
  length  = 32
  special = false
}

resource "aws_mq_broker" "principal" {
  broker_name                = var.nome
  engine_type                = "RabbitMQ"
  engine_version             = var.mq_versao
  host_instance_type         = var.mq_instancia
  deployment_mode            = var.mq_cluster ? "CLUSTER_MULTI_AZ" : "SINGLE_INSTANCE"
  subnet_ids                 = var.mq_cluster ? aws_subnet.privada[*].id : [aws_subnet.privada[0].id]
  security_groups            = [aws_security_group.mq.id]
  publicly_accessible        = false
  auto_minor_version_upgrade = true

  user {
    username = "app"
    password = random_password.mq.result
  }

  logs {
    general = true
  }
}

resource "aws_secretsmanager_secret" "mq" {
  name                    = "${var.nome}/mq"
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "mq" {
  secret_id     = aws_secretsmanager_secret.mq.id
  secret_string = jsonencode({ username = "app", password = random_password.mq.result })
}
