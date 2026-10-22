output "url" {
  value = "http://${aws_lb.api.dns_name}"
}

output "ecr" {
  value = aws_ecr_repository.app.repository_url
}

output "comando_migracao" {
  value = join(" ", [
    "aws ecs run-task --cluster ${aws_ecs_cluster.principal.name}",
    "--task-definition ${aws_ecs_task_definition.tarefa["migrate"].family}",
    "--launch-type FARGATE",
    "--network-configuration 'awsvpcConfiguration={subnets=[${join(",", aws_subnet.privada[*].id)}],securityGroups=[${aws_security_group.workers.id}],assignPublicIp=DISABLED}'",
  ])
}
