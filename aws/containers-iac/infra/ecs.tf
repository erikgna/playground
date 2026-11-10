# Os programas rodando na AWS (ECS Fargate).

# Os programas que ficam sempre ligados. Todos usam a mesma imagem, só muda o comando.
locals {
  servicos = {
    api        = { comando = ["node", "api.js"], porta = 3000, desejado = var.api_minimo, sg = aws_security_group.api.id }
    dispatcher = { comando = ["node", "dispatcher.js"], porta = null, desejado = 1, sg = aws_security_group.workers.id }
    worker     = { comando = ["node", "worker.js"], porta = null, desejado = 2, sg = aws_security_group.workers.id }
  }

  # migrate não fica ligado: roda uma vez, na mão, antes de cada atualização.
  tarefas = merge(local.servicos, {
    migrate = { comando = ["node", "migrate.js"], porta = null, desejado = 0, sg = aws_security_group.workers.id }
  })

  rds_segredo = aws_db_instance.principal.master_user_secret[0].secret_arn

  # Configurações sem segredo (podem aparecer no console).
  ambiente = [
    { name = "PGHOST", value = aws_db_instance.principal.address },
    { name = "PGPORT", value = tostring(aws_db_instance.principal.port) },
    { name = "PGDATABASE", value = aws_db_instance.principal.db_name },
    { name = "PGSSLMODE", value = "no-verify" },
    { name = "AMQP_PROTOCOL", value = "amqps" },
    { name = "AMQP_HOST", value = regex("^amqps://([^:]+)", aws_mq_broker.principal.instances[0].endpoints[0])[0] },
    { name = "AMQP_PORT", value = "5671" },
  ]

  # Senhas: lidas do cofre quando a tarefa liga. Não aparecem no console.
  segredos = [
    { name = "PGUSER", valueFrom = "${local.rds_segredo}:username::" },
    { name = "PGPASSWORD", valueFrom = "${local.rds_segredo}:password::" },
    { name = "AMQP_USER", valueFrom = "${aws_secretsmanager_secret.mq.arn}:username::" },
    { name = "AMQP_PASSWORD", valueFrom = "${aws_secretsmanager_secret.mq.arn}:password::" },
  ]
}

# O agrupamento onde os containers rodam.
resource "aws_ecs_cluster" "principal" {
  name = var.nome

  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

# Onde ficam os logs de cada programa (guardados por 14 dias).
resource "aws_cloudwatch_log_group" "tarefa" {
  for_each          = local.tarefas
  name              = "/ecs/${var.nome}/${each.key}"
  retention_in_days = 14
}

# A "ficha" de cada programa: imagem, comando, memória, senhas e health check.
# - stopTimeout: quanto tempo o programa tem para terminar o trabalho ao desligar.
# - healthCheck usa /health/live: se falhar, a AWS mata o container. Por isso não depende do banco.
resource "aws_ecs_task_definition" "tarefa" {
  for_each                 = local.tarefas
  family                   = "${var.nome}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execucao.arn
  task_role_arn            = aws_iam_role.tarefa[each.key].arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([{
    name                   = each.key
    image                  = "${aws_ecr_repository.app.repository_url}:${var.imagem_tag}"
    essential              = true
    command                = each.value.comando
    readonlyRootFilesystem = true
    stopTimeout            = 30
    environment            = concat(local.ambiente, [{ name = "SERVICO", value = each.key }])
    secrets                = local.segredos
    portMappings           = each.value.porta == null ? [] : [{ containerPort = each.value.porta, protocol = "tcp" }]
    healthCheck = each.value.porta == null ? null : {
      command     = ["CMD", "node", "-e", "fetch('http://localhost:${each.value.porta}/health/live').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
      interval    = 15
      timeout     = 5
      retries     = 3
      startPeriod = 10
    }
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.tarefa[each.key].name
        awslogs-region        = var.regiao
        awslogs-stream-prefix = each.key
      }
    }
  }])
}

# Mantém N cópias de cada programa sempre ligadas.
# - Atualização sem derrubar nada (100% das cópias ficam de pé até as novas estarem boas).
# - Se a versão nova falhar, volta sozinho para a anterior (circuit breaker).
# - ignore_changes: não desfaz o número de cópias que o ajuste automático escolheu.
# - depends_on: coisas que precisam existir antes, mas que o Terraform não percebe sozinho.
resource "aws_ecs_service" "servico" {
  for_each                           = local.servicos
  name                               = each.key
  cluster                            = aws_ecs_cluster.principal.id
  task_definition                    = aws_ecs_task_definition.tarefa[each.key].arn
  desired_count                      = each.value.desejado
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  health_check_grace_period_seconds  = each.value.porta == null ? null : 30

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = aws_subnet.privada[*].id
    security_groups  = [each.value.sg]
    assign_public_ip = false
  }

  dynamic "load_balancer" {
    for_each = each.value.porta == null ? [] : [each.value.porta]
    content {
      target_group_arn = aws_lb_target_group.api.arn
      container_name   = each.key
      container_port   = load_balancer.value
    }
  }

  lifecycle {
    ignore_changes = [desired_count]
  }

  depends_on = [aws_lb_listener.http, aws_iam_role_policy.execucao_segredos, aws_secretsmanager_secret_version.mq]
}

# A API aumenta ou diminui sozinha entre o mínimo e o máximo de cópias...
resource "aws_appautoscaling_target" "api" {
  service_namespace  = "ecs"
  scalable_dimension = "ecs:service:DesiredCount"
  resource_id        = "service/${aws_ecs_cluster.principal.name}/${aws_ecs_service.servico["api"].name}"
  min_capacity       = var.api_minimo
  max_capacity       = var.api_maximo
}

# ...tentando manter o uso de CPU perto de 60%.
resource "aws_appautoscaling_policy" "api_cpu" {
  name               = "${var.nome}-api-cpu"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.api.service_namespace
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  resource_id        = aws_appautoscaling_target.api.resource_id

  target_tracking_scaling_policy_configuration {
    target_value = 60

    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}
