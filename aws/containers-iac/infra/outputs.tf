# Informações mostradas no fim do `terraform apply`.

# Endereço público da API.
output "url" {
  value = "http://${aws_lb.api.dns_name}"
}

# Para onde enviar as imagens.
output "ecr" {
  value = aws_ecr_repository.app.repository_url
}

# Comando pronto para rodar o migrate antes de atualizar.
output "comando_migracao" {
  value = join(" ", [
    "aws ecs run-task --cluster ${aws_ecs_cluster.principal.name}",
    "--task-definition ${aws_ecs_task_definition.tarefa["migrate"].family}",
    "--launch-type FARGATE",
    "--network-configuration 'awsvpcConfiguration={subnets=[${join(",", aws_subnet.privada[*].id)}],securityGroups=[${aws_security_group.workers.id}],assignPublicIp=DISABLED}'",
  ])
}
