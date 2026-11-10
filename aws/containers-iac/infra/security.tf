# Firewalls: quem pode falar com quem.

# Um "firewall" para cada grupo de peças.
resource "aws_security_group" "alb" {
  name   = "${var.nome}-alb"
  vpc_id = aws_vpc.principal.id
}

resource "aws_security_group" "api" {
  name   = "${var.nome}-api"
  vpc_id = aws_vpc.principal.id
}

resource "aws_security_group" "workers" {
  name   = "${var.nome}-workers"
  vpc_id = aws_vpc.principal.id
}

resource "aws_security_group" "rds" {
  name   = "${var.nome}-rds"
  vpc_id = aws_vpc.principal.id
}

resource "aws_security_group" "mq" {
  name   = "${var.nome}-mq"
  vpc_id = aws_vpc.principal.id
}

# Internet -> balanceador (porta 80). É a única entrada aberta para a internet.
resource "aws_vpc_security_group_ingress_rule" "alb_http" {
  security_group_id = aws_security_group.alb.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
}

# Balanceador -> API (porta 3000).
resource "aws_vpc_security_group_egress_rule" "alb_api" {
  security_group_id            = aws_security_group.alb.id
  referenced_security_group_id = aws_security_group.api.id
  ip_protocol                  = "tcp"
  from_port                    = 3000
  to_port                      = 3000
}

# A API só aceita pedidos vindos do balanceador.
resource "aws_vpc_security_group_ingress_rule" "api_alb" {
  security_group_id            = aws_security_group.api.id
  referenced_security_group_id = aws_security_group.alb.id
  ip_protocol                  = "tcp"
  from_port                    = 3000
  to_port                      = 3000
}

# API e workers podem sair para qualquer lugar (banco, fila, serviços da AWS).
resource "aws_vpc_security_group_egress_rule" "saida" {
  for_each          = { api = aws_security_group.api.id, workers = aws_security_group.workers.id }
  security_group_id = each.value
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

# O banco aceita conexões da API e dos workers.
resource "aws_vpc_security_group_ingress_rule" "rds" {
  for_each                     = { api = aws_security_group.api.id, workers = aws_security_group.workers.id }
  security_group_id            = aws_security_group.rds.id
  referenced_security_group_id = each.value
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

# A fila aceita só os workers (dispatcher e worker). A API não precisa dela.
resource "aws_vpc_security_group_ingress_rule" "mq" {
  security_group_id            = aws_security_group.mq.id
  referenced_security_group_id = aws_security_group.workers.id
  ip_protocol                  = "tcp"
  from_port                    = 5671
  to_port                      = 5671
}
