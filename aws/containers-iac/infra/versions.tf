# Versões do Terraform e dos plugins ("providers") que ele usa.

terraform {
  required_version = ">= 1.9"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

# Com offline=true, o Terraform não tenta falar com a AWS (usado com senhas falsas nos testes).
provider "aws" {
  region                      = var.regiao
  skip_credentials_validation = var.offline
  skip_requesting_account_id  = var.offline
  skip_metadata_api_check     = var.offline

  default_tags {
    tags = {
      projeto        = var.nome
      gerenciado_por = "terraform"
    }
  }
}
