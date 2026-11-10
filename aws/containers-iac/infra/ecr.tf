# Repositório de imagens.

# Onde as imagens ficam guardadas.
# IMMUTABLE: uma versão publicada nunca muda. Assim dá para voltar a ela com segurança.
resource "aws_ecr_repository" "app" {
  name                 = var.nome
  image_tag_mutability = "IMMUTABLE"
  force_delete         = !var.protecao_exclusao

  image_scanning_configuration {
    scan_on_push = true
  }
}

# Apaga imagens antigas, guardando só as 30 mais recentes.
resource "aws_ecr_lifecycle_policy" "app" {
  repository = aws_ecr_repository.app.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "mantem as 30 imagens mais recentes"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 30 }
      action       = { type = "expire" }
    }]
  })
}
