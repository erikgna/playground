# Testes da infraestrutura. Rodam com uma AWS de mentira: nada é criado de verdade.
# Uso: ./tf.sh test

# AWS de mentira. Damos valores com formato real porque o Terraform recusa
# os valores aleatórios que o mock inventa (ex.: endereços da AWS mal formatados).
mock_provider "aws" {
  mock_resource "aws_db_instance" {
    defaults = {
      address = "notificacoes.abc123.us-east-1.rds.amazonaws.com"
      port    = 5432
      master_user_secret = [{
        secret_arn    = "arn:aws:secretsmanager:us-east-1:111111111111:secret:rds-mock"
        kms_key_id    = ""
        secret_status = "active"
      }]
    }
  }

  mock_resource "aws_mq_broker" {
    defaults = {
      instances = [{
        console_url = ""
        ip_address  = ""
        endpoints   = ["amqps://b-mock.mq.us-east-1.amazonaws.com:5671"]
      }]
    }
  }

  mock_resource "aws_secretsmanager_secret" {
    defaults = {
      arn = "arn:aws:secretsmanager:us-east-1:111111111111:secret:mq-mock"
    }
  }

  mock_resource "aws_lb" {
    defaults = {
      arn = "arn:aws:elasticloadbalancing:us-east-1:111111111111:loadbalancer/app/notificacoes/abc"
    }
  }

  mock_resource "aws_lb_target_group" {
    defaults = {
      arn = "arn:aws:elasticloadbalancing:us-east-1:111111111111:targetgroup/notificacoes-api/abc"
    }
  }

  mock_resource "aws_iam_role" {
    defaults = {
      arn = "arn:aws:iam::111111111111:role/mock"
    }
  }

  mock_resource "aws_ecr_repository" {
    defaults = {
      repository_url = "111111111111.dkr.ecr.us-east-1.amazonaws.com/notificacoes"
    }
  }
}

mock_provider "random" {
  mock_resource "random_password" {
    defaults = {
      result = "senha-mock-com-32-caracteres-xyz"
    }
  }
}

variables {
  imagem_tag = "v1.0.0"
}

# Cada "run" abaixo é um teste. O nome diz a regra que ele confere.

run "um_nat_por_padrao" {
  command = plan

  assert {
    condition     = length(aws_nat_gateway.principal) == 1 && length(aws_route_table.privada) == 2
    error_message = "esperado 1 NAT compartilhado por 2 tabelas privadas"
  }
}

run "nat_por_az" {
  command = plan

  variables {
    nat_por_az = true
  }

  assert {
    condition     = length(aws_nat_gateway.principal) == 2
    error_message = "esperado 1 NAT por AZ"
  }
}

run "nat_por_az_isola_rotas" {
  variables {
    nat_por_az = true
  }

  assert {
    condition     = aws_route_table.privada[0].route.*.nat_gateway_id != aws_route_table.privada[1].route.*.nat_gateway_id
    error_message = "cada subnet privada deve sair pelo NAT da propria AZ"
  }
}

# Deve FALHAR de propósito: a versão "latest" não é aceita.
run "latest_rejeitada" {
  command = plan

  variables {
    imagem_tag = "latest"
  }

  expect_failures = [var.imagem_tag]
}

run "banco_privado_e_cifrado" {
  command = plan

  assert {
    condition     = !aws_db_instance.principal.publicly_accessible && aws_db_instance.principal.storage_encrypted
    error_message = "RDS deve ser privado e cifrado"
  }

  assert {
    condition     = aws_db_instance.principal.manage_master_user_password
    error_message = "senha do RDS deve ser gerenciada pelo Secrets Manager, fora do state"
  }
}

run "so_alb_aberto_para_internet" {
  assert {
    condition = alltrue([
      for r in concat(values(aws_vpc_security_group_ingress_rule.rds), [aws_vpc_security_group_ingress_rule.mq, aws_vpc_security_group_ingress_rule.api_alb]) :
      r.cidr_ipv4 == null
    ])
    error_message = "so o ALB pode ter ingress por CIDR"
  }
}

run "rds_aceita_api_e_workers" {
  assert {
    condition     = toset([for r in aws_vpc_security_group_ingress_rule.rds : r.referenced_security_group_id]) == toset([aws_security_group.api.id, aws_security_group.workers.id])
    error_message = "RDS deve aceitar exatamente api e workers"
  }
}

run "api_nao_alcanca_broker" {
  assert {
    condition     = aws_vpc_security_group_ingress_rule.mq.referenced_security_group_id == aws_security_group.workers.id
    error_message = "a API usa outbox, nao deve falar com o broker"
  }
}

run "segredos_fora_do_environment" {
  assert {
    condition = alltrue([
      for td in aws_ecs_task_definition.tarefa :
      length([for e in jsondecode(td.container_definitions)[0].environment : e if can(regex("PASSWORD|USER", e.name))]) == 0
    ])
    error_message = "credenciais nao podem ir em environment (aparecem em DescribeTaskDefinition)"
  }

  assert {
    condition = alltrue([
      for td in aws_ecs_task_definition.tarefa :
      length(jsondecode(td.container_definitions)[0].secrets) == 4
    ])
    error_message = "toda tarefa recebe as 4 credenciais via secrets"
  }
}

run "execucao_le_so_os_dois_segredos" {
  assert {
    condition = toset(jsondecode(aws_iam_role_policy.execucao_segredos.policy).Statement[0].Resource) == toset([
      "arn:aws:secretsmanager:us-east-1:111111111111:secret:rds-mock",
      "arn:aws:secretsmanager:us-east-1:111111111111:secret:mq-mock",
    ])
    error_message = "role de execucao deve ler exatamente os segredos do RDS e do MQ"
  }
}

run "endpoint_amqp_extraido" {
  assert {
    condition     = contains(jsondecode(aws_ecs_task_definition.tarefa["worker"].container_definitions)[0].environment, { name = "AMQP_HOST", value = "b-mock.mq.us-east-1.amazonaws.com" })
    error_message = "AMQP_HOST deve ser o host do endpoint amqps"
  }
}

run "so_api_atras_do_alb" {
  assert {
    condition     = length(aws_ecs_service.servico["api"].load_balancer) == 1 && length(aws_ecs_service.servico["worker"].load_balancer) == 0 && length(aws_ecs_service.servico["dispatcher"].load_balancer) == 0
    error_message = "so a API recebe trafego do ALB"
  }

  assert {
    condition     = !contains(keys(aws_ecs_service.servico), "migrate")
    error_message = "migrate e tarefa avulsa, nao servico"
  }
}

run "deploy_com_rollback_automatico" {
  command = plan

  assert {
    condition     = alltrue([for s in aws_ecs_service.servico : s.deployment_circuit_breaker[0].enable && s.deployment_circuit_breaker[0].rollback])
    error_message = "todo servico precisa de circuit breaker com rollback"
  }

  assert {
    condition     = alltrue([for s in aws_ecs_service.servico : s.deployment_minimum_healthy_percent == 100])
    error_message = "deploy nao pode derrubar capacidade"
  }
}

run "health_checks_separados" {
  assert {
    condition     = aws_lb_target_group.api.health_check[0].path == "/health/ready"
    error_message = "ALB decide trafego por readiness"
  }

  assert {
    condition     = strcontains(jsondecode(aws_ecs_task_definition.tarefa["api"].container_definitions)[0].healthCheck.command[3], "/health/live")
    error_message = "health check do container (que mata a tarefa) deve usar liveness"
  }
}
