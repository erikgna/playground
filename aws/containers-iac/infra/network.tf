# Rede: onde cada peça fica e por onde sai para a internet.

# A rede particular do projeto dentro da AWS.
resource "aws_vpc" "principal" {
  cidr_block           = var.cidr_vpc
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = var.nome }
}

# Uma parte pública da rede por zona. Aqui ficam o balanceador e o NAT.
resource "aws_subnet" "publica" {
  count                   = length(var.azs)
  vpc_id                  = aws_vpc.principal.id
  availability_zone       = var.azs[count.index]
  cidr_block              = cidrsubnet(var.cidr_vpc, 8, count.index)
  map_public_ip_on_launch = false
  tags                    = { Name = "${var.nome}-publica-${var.azs[count.index]}" }
}

# Uma parte privada da rede por zona. Aqui ficam os programas, o banco e a fila.
resource "aws_subnet" "privada" {
  count             = length(var.azs)
  vpc_id            = aws_vpc.principal.id
  availability_zone = var.azs[count.index]
  cidr_block        = cidrsubnet(var.cidr_vpc, 8, count.index + 10)
  tags              = { Name = "${var.nome}-privada-${var.azs[count.index]}" }
}

# A porta da rede para a internet.
resource "aws_internet_gateway" "principal" {
  vpc_id = aws_vpc.principal.id
}

# A parte pública sai direto pela porta da internet.
resource "aws_route_table" "publica" {
  vpc_id = aws_vpc.principal.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.principal.id
  }
}

resource "aws_route_table_association" "publica" {
  count          = length(var.azs)
  subnet_id      = aws_subnet.publica[count.index].id
  route_table_id = aws_route_table.publica.id
}

# NAT: deixa a parte privada acessar a internet, só para sair. Ninguém de fora entra.
resource "aws_eip" "nat" {
  count  = var.nat_por_az ? length(var.azs) : 1
  domain = "vpc"
}

resource "aws_nat_gateway" "principal" {
  count         = length(aws_eip.nat)
  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.publica[count.index].id
  depends_on    = [aws_internet_gateway.principal]
}

# A parte privada sai pelo NAT (o da própria zona, se houver um por zona).
resource "aws_route_table" "privada" {
  count  = length(var.azs)
  vpc_id = aws_vpc.principal.id

  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.principal[min(count.index, length(aws_nat_gateway.principal) - 1)].id
  }
}

resource "aws_route_table_association" "privada" {
  count          = length(var.azs)
  subnet_id      = aws_subnet.privada[count.index].id
  route_table_id = aws_route_table.privada[count.index].id
}
