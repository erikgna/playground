# POC: Containerizar os serviços e provisionar infraestrutura com Terraform

Checklist das Semanas 9–10 (AWS e infraestrutura) do plano de estudos.

> Containerizar os serviços e provisionar infraestrutura com Terraform ou AWS CDK.

Os serviços são uma versão mínima da plataforma de `system-design/notificacoes`: `api` (ingestão com
idempotência + outbox), `dispatcher` (relay da outbox com `SKIP LOCKED` e publisher confirms), `worker`
(consumidor com ack manual) e `migrate` (tarefa avulsa). Node puro, sem framework: o assunto aqui é o
container e a infraestrutura, não o NestJS.

Stack: Node 24, `pg` 8, `amqplib` 0.10, PostgreSQL 16, RabbitMQ 4.1, Docker 29 (containerd image store),
Terraform 1.13.3 (em container), provider AWS 6.x.

Tudo roda localmente. Nenhum recurso é criado na AWS: o `plan` usa credenciais falsas e os testes usam
`mock_provider`.

```bash
docker compose up -d --build --wait
./experimentos/01_imagens.sh
./experimentos/02_sinais.sh
./experimentos/03_dependencias.sh
./experimentos/04_encerramento_worker.sh
./experimentos/05_terraform.sh
```

```
app/                    um código, uma imagem, quatro comandos (api, dispatcher, worker, migrate)
  Dockerfile            node:24-alpine multi-stage, usuário node
  Dockerfile.distroless distroless nonroot, sem shell
  Dockerfile.ingenuo    o que não fazer, para comparar
infra/                  Terraform: VPC, ALB, ECS Fargate, RDS, Amazon MQ, ECR, Secrets Manager, IAM
  tests/                terraform test com mock_provider
tf.sh                   terraform via docker (hashicorp/terraform:1.13.3)
experimentos/           os scripts que geram as tabelas abaixo
```

---

## 1. Decisões

| Decisão | Escolha | Por quê | Alternativa descartada |
|---|---|---|---|
| IaC | Terraform | Já é o que o design de notificações e o `getjar-infrastructure` usam; `plan` explícito e testável offline | CDK: gera CloudFormation, `cdk synth` não testa nada sem conta; mais uma camada (TS → CFN → AWS) para depurar |
| Runtime | ECS Fargate | Segue o `init.md` (não começar por Kubernetes); sem nó para gerenciar | EKS + KEDA do design (seção 5.2). **Diverge do design**: o design precisa de um ADR registrando a troca |
| Imagens | uma imagem, `command` diferente por serviço | Um build, uma tag, deploy atômico das quatro peças; o código é compartilhado (`lib.js`) | uma imagem por serviço: 4 builds e 4 tags que podem divergir |
| Migração | tarefa ECS avulsa (`migrate`) antes do deploy, com `pg_advisory_lock` | Migração rodando no boot de cada réplica faz N réplicas migrarem ao mesmo tempo | migrar no `start` da API |
| Segredos | `secrets` da task definition, lidos do Secrets Manager no start da tarefa | O valor nunca aparece em `DescribeTaskDefinition` nem no console | `environment` com a senha |
| Senha do RDS | `manage_master_user_password` | A senha nunca passa pelo Terraform, logo nunca entra no state | `random_password` → state (é o que acontece com o MQ, ver seção 6) |
| Tags de imagem | ECR `IMMUTABLE` + validação que rejeita `latest` | Rollback precisa de "a versão anterior" existir e não ter mudado | tag mutável |
| Arquitetura | `ARM64` (Graviton) | Mais barato no Fargate e é o que o Mac já builda nativamente | x86 exige `--platform linux/amd64` + emulação no build |

---

## 2. Imagem (`01_imagens.sh`)

| Imagem | Comprimida (o que o Fargate baixa) | Em disco | Camadas | Usuário | Shell | Conteúdo de `/app` |
|---|---|---|---|---|---|---|
| `ingenuo` (`node:24`, `COPY . .`, `npm install`) | 401 MB | 1.63 GB | 11 | root | sim | código **+ Dockerfiles + .dockerignore + node_modules do host** |
| `alpine` (multi-stage) | 62 MB | 240 MB | 8 | node | sim | só código e `node_modules` de produção |
| `distroless` (nonroot) | 52 MB | 213 MB | 23 | 65532 | não | idem |

Rebuild depois de adicionar um arquivo `.js`:

| Imagem | `npm install` |
|---|---|
| ingenuo | reexecutou (o `COPY . .` vem antes do install e invalida o cache) |
| alpine / distroless | cache (só `package.json` + `package-lock.json` entram antes do `npm ci`) |

- **O número de "tamanho" depende do image store.** Com o containerd snapshotter (Docker 29),
  `docker image inspect .Size` é o tamanho **comprimido** e `docker image ls` mostra o desempacotado. Os
  dois importam por motivos diferentes: o comprimido é o tempo de pull no cold start do Fargate (que não tem
  cache de imagem entre tarefas), o desempacotado é o disco efêmero da tarefa.
- **O ingênuo copia o `node_modules` do macOS e depois roda `npm install` em cima.** Com `pg` e `amqplib`
  (JS puro) funciona; com qualquer dependência nativa (bcrypt, sharp) o binário do Mac vai para o Linux.
  `.dockerignore` não é cosmético.
- **Multi-stage aqui ganha pouco em tamanho** (não há build step: TypeScript, bundler). O ganho real foi a
  base (`node:24` → `alpine`) e a ordem das camadas. Multi-stage vale mais quando existe `tsc`/devDependencies.
- **Distroless economiza 10 MB e cobra caro:** sem shell não existe `docker exec ... sh`, e o `ENTRYPOINT` já
  é o node, então o comando vira `["worker.js"]` em vez de `["node", "worker.js"]`. Trocar a base quebraria
  o `command` das task definitions e o health check (`node -e ...`). Fiquei com alpine.
- **Alpine é musl.** O estágio `deps` do distroless usa `node:24-slim` (glibc) de propósito: instalar
  dependências nativas em alpine e copiar para Debian quebraria.

---

## 3. PID 1 e sinais (`02_sinais.sh`)

`docker stop` (e o ECS ao parar uma tarefa) manda `SIGTERM`, espera o prazo e manda `SIGKILL`. O servidor
de teste (`experimentos/sinal/sinal.js`) leva 2 s para "limpar" ao receber `SIGTERM` e grava um arquivo
quando termina.

| Variante | Base | `docker stop` | Exit | Handler rodou | Limpeza terminou | Processos |
|---|---|---|---|---|---|---|
| `["node", ...]` sem handler | alpine | **10.1 s** | 137 | não | não | `1:node` |
| `["node", ...]` com handler | alpine | 2.1 s | 0 | sim | sim | `1:node` |
| `sh -c "node ..."` | alpine | 2.1 s | 0 | sim | sim | `1:node` |
| `sh -c "cd /x && node ..."` | alpine | 2.1 s | 0 | sim | sim | `1:node` |
| `npm start` | alpine | 2.2 s | 0 | sim | sim | `1:npm`, `node` |
| `--init` sem handler | alpine | 0.1 s | 143 | não | não | `1:docker-init`, `node` |
| `--init` com handler | alpine | 2.1 s | 0 | sim | sim | `1:docker-init`, `node` |
| `sh -c "node ..."` | debian | **10.1 s** | 137 | não | não | `1:sh`, `node` |
| `sh -c "cd /x && node ..."` | debian | **10.1 s** | 137 | não | não | `1:sh`, `node` |
| `npm start` | debian | **0.6 s** | **1** | **não** | **não** | `1:npm`, `sh`, `node` |

O que eu achava antes e o que a medição mostrou:

- **PID 1 ignora sinais sem handler.** O kernel não aplica a ação padrão (terminar) de `SIGTERM` ao PID 1 de
  um namespace. Sem handler, o node como PID 1 só morre no `SIGKILL` (137) após o prazo inteiro. Fora do
  PID 1 (com `--init`), o mesmo node sem handler morre na hora com 143 (128 + 15).
- **"Shell form é sempre ruim" é falso no alpine.** O `sh` do busybox faz `exec` do último comando de
  `sh -c`, inclusive depois de `&&`: o node vira PID 1 e recebe o sinal. O `dash` do Debian **não** faz isso,
  fica como PID 1, não repassa o sinal e o container leva 10 s para morrer. O mesmo `CMD` se comporta
  diferente conforme a imagem base.
- **`npm start` no Debian é o pior caso, e parece o melhor.** Para em 0.6 s, mais rápido que todas as
  variantes corretas. Mas o handler nunca roda: o npm repassa o `SIGTERM` para o `sh` intermediário (dash),
  que morre; o npm sai com 1; quando o PID 1 sai, o kernel mata todo o resto do namespace com `SIGKILL`. O
  node é morto sem limpeza. **Parada rápida não é parada graciosa.** No alpine o busybox elimina o `sh`
  intermediário e o npm repassa direto para o node, por isso funciona.
- **Conclusão para o Dockerfile:** exec form chamando `node` direto + handler de `SIGTERM` no código. É o que
  `app/Dockerfile` faz. `--init`/tini só é necessário quando o processo cria filhos (reaping de zumbis).

---

## 4. Dependências fora (`03_dependencias.sh`)

| Momento | POST | `/health/live` | `/health/ready` | Outbox pendente | Entregues | dispatcher / worker |
|---|---|---|---|---|---|---|
| normal | 202 x20 | 200 | 200 | 0 | 20 | running |
| RabbitMQ parado | **202 x20** | 200 | **200** | **20** | 20 | restarting (`broker_caiu`, exit 1) |
| RabbitMQ volta | | 200 | 200 | 0 (drenou em 3 s) | 40 | running |
| Postgres parado | 500 x5 | **200** | **503** | | | container da API `unhealthy` |
| Postgres volta | 202 x5 | 200 | 200 | 0 | 45 | running |

- **A API não depende do broker**, por causa da outbox. Com o RabbitMQ fora ela continua aceitando, e o
  trabalho espera no Postgres. Por isso a readiness da API checa só o banco, e o security group do MQ nem
  aceita conexão da API (testado no Terraform).
- **dispatcher e worker são crash-only.** Não há lógica de reconexão: conexão com o broker caiu,
  `process.exit(1)`, e o orquestrador reinicia (com backoff). Menos código, e o estado de recuperação é o
  mesmo do boot, que já é testado em todo deploy.
- **Liveness ≠ readiness, e no ECS isso é crítico.** Com o banco fora, a API está viva (liveness 200), só
  não está pronta (readiness 503). O Compose apenas marca `unhealthy`. **No ECS, health check de container
  `unhealthy` mata a tarefa.** Se o health check do container usasse `/health/ready`, uma queda do RDS
  derrubaria todas as tarefas da API em loop, e elas voltariam sem banco do mesmo jeito. Por isso, no
  Terraform: container health check → `/health/live`; ALB target group → `/health/ready`.

---

## 5. Encerramento com mensagens em voo (`04_encerramento_worker.sh`)

Worker com `prefetch 10` e provedor simulado de 3 s (`ATRASO_PROVEDOR_MS=3000`). 10 mensagens entram, o
worker pega as 10, e então o container é parado.

| Parada | Duração | Exit | Entregues no momento da parada | Reentregas depois de reiniciar |
|---|---|---|---|---|
| `SIGTERM`, prazo 10 s | 2 s | 0 | 10 de 10 (`drenando emVoo=10` → `encerrado 2036ms`) | 0 |
| `SIGTERM`, prazo 1 s | 2 s | 137 | 0 de 10 | 10 |
| `SIGKILL` | 0 s | 137 | 0 de 10 | 10 |

- O encerramento do worker é: `basic.cancel` (para de receber), espera o que está em voo terminar e dar
  ack, fecha a conexão. Com prazo suficiente, nada é reentregue.
- **Prazo curto é igual a `SIGKILL`.** O handler começou (`drenando`), mas o `SIGKILL` chegou no meio. No ECS
  esse prazo é o `stopTimeout` da container definition (padrão 30 s, máximo 120 s no Fargate). Ele precisa
  ser maior que `prefetch × latência do provedor` no pior caso, ou o prefetch precisa ser menor.
- **Morrer no meio da chamada ao provedor é o que gera duplicata para o usuário.** As 10 reentregas tiveram
  efeito no banco (o `UPDATE ... WHERE status = 'pending'` não tinha rodado). Mas, em produção, o e-mail pode
  ter saído antes do kill. A idempotência do nosso lado não cobre isso; é a chave de dedupe enviada ao
  provedor (design, seção 3) que cobre.
- **As métricas do RabbitMQ atrasam.** `rabbitmqctl list_queues messages_unacknowledged` mostrou 0 com 10
  mensagens em voo e 10 depois que o worker já tinha dado ack e saído: é amostragem periódica
  (`collect_statistics_interval`, 5 s), não estado real. A primeira versão do script esperava a fila zerar
  por essa métrica e dava resultados errados. O banco e os logs são a fonte da verdade. Isso importa para
  autoscaling por profundidade de fila: a métrica tem atraso embutido.

---

## 6. Terraform (`05_terraform.sh`)

```mermaid
flowchart TB
  internet((internet)) -->|80| ALB
  subgraph VPC 10.20.0.0/16
    subgraph publicas [subnets públicas x2]
      ALB
      NAT[NAT gateway x1<br/>x2 com nat_por_az]
    end
    subgraph privadas [subnets privadas x2]
      API[ECS api<br/>2..10 tarefas, CPU 60%]
      D[ECS dispatcher x1]
      W[ECS worker x2]
      M[migrate<br/>tarefa avulsa]
      RDS[(RDS Postgres 16)]
      MQ{{Amazon MQ RabbitMQ}}
    end
  end
  ALB -->|3000 /health/ready| API
  API -->|5432| RDS
  D & W & M -->|5432| RDS
  D & W -->|5671| MQ
  API & D & W -.->|egress via NAT| ECR[ECR / Secrets Manager / CloudWatch Logs]
```

Security groups: `alb` (80 da internet, sai só para `api:3000`), `api` (entra só do `alb`), `workers`
(sem ingress), `rds` (5432 de `api` e `workers`), `mq` (5671 só de `workers`).

### 6.1 Plan offline

`plan` com `AWS_ACCESS_KEY_ID=fake` e `offline=true` (liga `skip_credentials_validation`,
`skip_requesting_account_id`, `skip_metadata_api_check`): **60 recursos, nenhuma chamada à AWS**. Só
funciona porque a configuração não tem nenhum `data` source que consulte a API (`aws_availability_zones`,
`aws_caller_identity`): as AZs são variável e as policies são `jsonencode`, não `aws_iam_policy_document`.

`nat_por_az=true` adiciona 1 EIP + 1 NAT, e cada tabela privada passa a sair pelo NAT da própria AZ. É o
trade-off clássico: 1 NAT (~US$ 32/mês + tráfego) com a AZ dele como ponto único de falha para a saída de
todas as tarefas, ou 2 NATs.

### 6.2 Testes com `mock_provider`

`terraform test` com o provider AWS mockado: `apply` em memória, sem conta. 14 testes, que garantem as
invariantes de segurança e operação, não a sintaxe:

| Teste | Invariante |
|---|---|
| `um_nat_por_padrao`, `nat_por_az`, `nat_por_az_isola_rotas` | topologia de saída |
| `latest_rejeitada` | `validation` da variável (`expect_failures`) |
| `banco_privado_e_cifrado` | RDS privado, cifrado, senha fora do state |
| `so_alb_aberto_para_internet` | nenhum ingress por CIDR além do ALB |
| `rds_aceita_api_e_workers`, `api_nao_alcanca_broker` | grafo de rede |
| `segredos_fora_do_environment` | credenciais só via `secrets` |
| `execucao_le_so_os_dois_segredos` | role de execução não lê `*` |
| `endpoint_amqp_extraido` | o `regex` sobre `instances[0].endpoints[0]` |
| `so_api_atras_do_alb` | só a API no target group; `migrate` não é serviço |
| `deploy_com_rollback_automatico` | circuit breaker com rollback, `minimum_healthy_percent=100` |
| `health_checks_separados` | ALB → readiness, container → liveness |

**Os testes falham quando deveriam?** Passaram de primeira, o que não prova nada. O script aplica 6
mutações na infraestrutura, uma de cada vez, e confere que algum teste quebra:

| Mutação | Teste que pegou |
|---|---|
| API passa a alcançar o broker | `api_nao_alcanca_broker` |
| senha do PG vai para `environment` | `segredos_fora_do_environment` |
| ALB checa liveness | `health_checks_separados` |
| RDS público | `banco_privado_e_cifrado` |
| rollback desligado | `deploy_com_rollback_automatico` |
| role de execução lê qualquer segredo | `execucao_le_so_os_dois_segredos` |

**Surpresa: o mock não desliga a validação do provider.** Na primeira rodada, 11 testes foram pulados:
o mock gera strings aleatórias de 8 caracteres para atributos computados, e o provider valida esses valores
com o schema dele (`"load_balancer_arn" (u5z1f02v) is an invalid ARN`, `password must be 12 to 250
characters`). Foi preciso mockar ARNs com formato real para `aws_lb`, `aws_lb_target_group` e `aws_iam_role`,
e uma senha de 32 caracteres. Também é por isso que o `master_user_secret` (bloco computado) precisa de
mock: sem ele, `[0]` falha numa lista vazia.

### 6.3 O que o Terraform faz que não é óbvio

- **Ordem de criação.** `aws_ecs_service` depende explicitamente do listener (sem ele, o ECS rejeita o target
  group "sem load balancer"), da policy de segredos (sem ela, a primeira tarefa falha com
  `ResourceInitializationError` ao buscar o segredo) e da *versão* do segredo do MQ (o segredo pode existir
  vazio). Nenhuma dessas dependências aparece nas referências, por isso o `depends_on`.
- **`ignore_changes = [desired_count]`.** Sem isso, todo `apply` desfaz o que o autoscaling decidiu e volta a
  API para o mínimo.
- **Segredo do MQ no state.** `random_password` → `aws_mq_broker.user.password` e
  `aws_secretsmanager_secret_version`: a senha fica em texto puro no state. O RDS não tem esse problema por
  causa do `manage_master_user_password`. Com o Amazon MQ não existe equivalente; a mitigação é o state
  remoto cifrado com acesso restrito (S3 + KMS), não incluído aqui.

---

## 7. O que NÃO foi verificado (precisa de uma conta AWS)

| Item | Risco |
|---|---|
| `mq_versao = "3.13"` | As versões aceitas pelo Amazon MQ mudam; conferir com `aws mq describe-broker-engine-types`. Local roda 4.1 |
| `PGSSLMODE=no-verify` | O RDS PG 15+ força TLS (`rds.force_ssl=1`), e o CA da AWS não está no bundle do Node, então `require` falha. `no-verify` cifra mas não autentica o servidor. O certo é embutir o bundle do RDS na imagem e usar `verify-full` |
| Sequência de parada no ECS | A documentação diz que o ECS tira o alvo do target group, espera o `deregistration_delay` (30 s) e só então manda `SIGTERM`. Se for assim, a readiness em 503 durante a drenagem é redundante no ECS (no Kubernetes ela é necessária). Não medido |
| `keepAliveTimeout = 65s` na API | Precisa ser maior que o `idle_timeout` do ALB (60 s); senão o Node fecha uma conexão que o ALB ainda considera aberta e o cliente recebe 502 intermitente. Configurado, não reproduzido |
| Health check do container no ARM64/Fargate | `node -e fetch(...)` sobe um processo node inteiro a cada 15 s dentro de uma tarefa de 256 CPU / 512 MB. Custo de memória e CPU não medido |

---

## 8. Divergências e pendências

- **Design diz EKS + KEDA, aqui é ECS.** Precisa virar `ADR-002` em `system-design/notificacoes`. Perde-se a
  escala dos workers pela profundidade da fila (KEDA); no ECS isso exigiria publicar a métrica da fila no
  CloudWatch e criar uma step scaling policy. Só a API escala (por CPU).
- **IAM ainda não é mínimo.** `AmazonECSTaskExecutionRolePolicy` dá `ecr:*` de leitura e `logs:*` em `*`; as
  task roles estão vazias e não têm condição `aws:SourceAccount`/`aws:SourceArn` (confused deputy). A app
  conecta ao RDS como usuário master. É o próximo item do checklist ("IAM com privilégios mínimos, secrets e
  CI/CD").
- **Sem HTTPS** (não há domínio/ACM), **sem VPC endpoints** (ECR, Secrets Manager e Logs saem pelo NAT, que é
  pago por GB), **sem state remoto**.
- **Migração sem estratégia de expand/contract.** O `migrate` usa `IF NOT EXISTS` e advisory lock para
  rodar N vezes com segurança, mas não resolve migração incompatível com a versão anterior da app durante o
  rolling deploy. Também está no próximo item do checklist.

## 9. Refatorações que eu faria

1. Mover a lista de serviços (`local.servicos`) para uma variável tipada e transformar `infra/` em um módulo
   `servico-ecs` + raiz. Hoje adicionar o `push-worker` do design é copiar uma linha, mas o módulo permitiria
   ambientes (`dev`, `prod`) com tamanhos diferentes sem duplicar código.
2. Trocar `PGSSLMODE=no-verify` pelo bundle de CA do RDS na imagem.
3. Health check do worker. Hoje ele não tem: um worker com a conexão do canal travada (sem cair) ficaria
   "running" para sempre. Um heartbeat em arquivo (`/tmp` como volume, porque o root filesystem é read-only)
   checado por `test -f` resolveria sem abrir porta.

## Perguntas em aberto

- Vale manter crash-only no dispatcher quando o broker oscila muito? Tarefas que reiniciam em
  sequência durante um deploy contam como falha para o circuit breaker, que pode reverter uma versão boa.
- O `npm start` no Debian sair com 1 em 0.6 s: o npm manda o sinal para o grupo de processos ou só para o
  filho direto? Ler `@npmcli/run-script` (`signal-manager.js`) para confirmar em vez de inferir pela árvore de
  processos.
