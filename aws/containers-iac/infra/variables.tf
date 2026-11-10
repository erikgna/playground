# Configurações que podem ser trocadas sem mexer no resto do código.

variable "nome" {
  type    = string
  default = "notificacoes"
}

variable "regiao" {
  type    = string
  default = "us-east-1"
}

variable "azs" {
  type    = list(string)
  default = ["us-east-1a", "us-east-1b"]
}

variable "cidr_vpc" {
  type    = string
  default = "10.20.0.0/16"
}

# true = um NAT por zona (mais caro, mas se uma zona cair a outra continua saindo para a internet).
variable "nat_por_az" {
  type    = bool
  default = false
}

# Versão da imagem a usar. Recusa "latest" para sempre saber exatamente o que está rodando.
variable "imagem_tag" {
  type = string

  validation {
    condition     = can(regex("^[0-9a-f]{7,40}$|^v[0-9]+\\.[0-9]+\\.[0-9]+$", var.imagem_tag))
    error_message = "imagem_tag deve ser um sha de commit ou semver (vX.Y.Z), nunca latest."
  }
}

variable "rds_classe" {
  type    = string
  default = "db.t4g.micro"
}

variable "rds_multi_az" {
  type    = bool
  default = false
}

variable "mq_instancia" {
  type    = string
  default = "mq.t3.micro"
}

variable "mq_versao" {
  type    = string
  default = "3.13"
}

variable "mq_cluster" {
  type    = bool
  default = false
}

variable "api_minimo" {
  type    = number
  default = 2
}

variable "api_maximo" {
  type    = number
  default = 10
}

# true = impede apagar o banco sem querer.
variable "protecao_exclusao" {
  type    = bool
  default = true
}

# true = não fala com a AWS (para testar sem conta).
variable "offline" {
  type    = bool
  default = false
}
