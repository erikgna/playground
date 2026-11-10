# Balanceador de carga (a porta de entrada da API).

# O balanceador: recebe os pedidos da internet e divide entre as cópias da API.
resource "aws_lb" "api" {
  name                       = var.nome
  load_balancer_type         = "application"
  subnets                    = aws_subnet.publica[*].id
  security_groups            = [aws_security_group.alb.id]
  idle_timeout               = 60
  drop_invalid_header_fields = true
}

# A lista de cópias da API que recebem pedidos.
# Usa /health/ready: se uma cópia não está pronta, ela para de receber pedidos (mas não é desligada).
resource "aws_lb_target_group" "api" {
  name                 = "${var.nome}-api"
  port                 = 3000
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = aws_vpc.principal.id
  deregistration_delay = 30

  health_check {
    path                = "/health/ready"
    matcher             = "200"
    interval            = 10
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 2
  }
}

# Escuta na porta 80 e repassa tudo para a API.
resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.api.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}
