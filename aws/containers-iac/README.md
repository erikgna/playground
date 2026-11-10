# Containers e infraestrutura na AWS

**Em uma frase:** pegamos um sistema pequeno de notificações, colocamos cada parte dentro de um
container e escrevemos em código tudo o que ele precisaria para rodar na AWS.

Nada é criado na AWS de verdade. Tudo roda no seu computador.

---

## Palavras que você vai ver

| Palavra | O que significa |
|---|---|
| **Container** | Um pacote com o programa e tudo o que ele precisa. Roda igual em qualquer máquina. |
| **Imagem** | O molde do container. Você monta uma vez e cria quantos containers quiser. |
| **Dockerfile** | A receita para montar a imagem. |
| **Docker Compose** | Liga vários containers juntos no seu computador. |
| **AWS** | A nuvem da Amazon: computadores e serviços que você aluga. |
| **Terraform** | Ferramenta onde você escreve "quero uma rede, um banco, um servidor..." e ela cria tudo. Isso se chama **infraestrutura como código**. |
| **Banco (PostgreSQL)** | Onde os dados ficam guardados. |
| **Fila (RabbitMQ)** | Uma lista de tarefas esperando alguém fazer. |
| **Health check** | Uma pergunta automática, repetida de tempos em tempos: "você está bem?". |
| **SIGTERM / SIGKILL** | Avisos para um programa parar. SIGTERM = "por favor, encerre". SIGKILL = "pare agora", sem chance de terminar nada. |

---

## O sistema

São quatro programas. Todos usam a mesma imagem.

| Programa | O que faz |
|---|---|
| `api` | Recebe o pedido "mande esta notificação" e guarda no banco. |
| `dispatcher` | Olha o banco e coloca os pedidos novos na fila. |
| `worker` | Pega um pedido da fila e entrega (aqui a entrega é de mentira). |
| `migrate` | Cria as tabelas do banco. Roda uma vez e termina. |

```
cliente → api → banco → dispatcher → fila → worker → "entregue!"
```

**Por que a API não manda direto para a fila?** Porque, se a fila cair, a API continua funcionando.
O pedido fica guardado no banco e sai depois. Esse truque se chama **outbox** ("caixa de saída").

**E se o cliente mandar o mesmo pedido duas vezes?** Cada pedido tem uma chave única
(`Idempotency-Key`). Se a chave já existe, a API não cria outro. Isso se chama **idempotência**.

---

## Como rodar

Precisa só do Docker.

```bash
docker compose up -d --build --wait     # liga banco, fila e os 4 programas
./experimentos/01_imagens.sh            # compara 3 jeitos de montar a imagem
./experimentos/02_sinais.sh             # testa como o container desliga
./experimentos/03_dependencias.sh       # derruba o banco e a fila para ver o que acontece
./experimentos/04_encerramento_worker.sh # desliga o worker no meio do trabalho
./experimentos/05_terraform.sh          # confere e testa a infraestrutura da AWS
```

## Pastas

```
app/           o código dos 4 programas
  Dockerfile              a receita boa (usada de verdade)
  Dockerfile.distroless   uma receita ainda menor, mas sem terminal
  Dockerfile.ingenuo      a receita ruim, para comparar
infra/         a infraestrutura da AWS em Terraform
  tests/       testes da infraestrutura (com uma AWS de mentira)
experimentos/  os scripts que geram os resultados abaixo
tf.sh          roda o Terraform dentro de um container
```

---

## O que aprendemos

### 1. Montar uma imagem pequena e segura

Comparamos três receitas:

| Receita | Tamanho para baixar | Roda como administrador? | Tem terminal? |
|---|---|---|---|
| ingênua | 401 MB | sim (ruim) | sim |
| alpine (a escolhida) | 62 MB | não | sim |
| distroless | 52 MB | não | não |

- **Use uma base pequena.** Só trocar a base derrubou de 401 MB para 62 MB. Imagem menor liga mais rápido.
- **Tenha um `.dockerignore`.** Sem ele, lixo do seu computador vai para dentro da imagem, até a pasta
  `node_modules` do Mac, que pode não funcionar no Linux.
- **A ordem importa.** Copie primeiro a lista de dependências, instale, e só depois copie o código.
  Assim, mudar uma linha de código não reinstala tudo.
- **Não rode como administrador (root).** Se alguém invadir, tem menos poder.
- **Distroless é menor, mas sem terminal** você não consegue entrar no container para investigar.
  Ficamos com alpine.

### 2. Desligar o container do jeito certo

Quando o Docker (ou a AWS) quer parar um container:

1. manda SIGTERM ("por favor, encerre");
2. espera um tempo (10 s no Docker);
3. se o programa não saiu, manda SIGKILL ("pare agora").

O programa precisa **ouvir** o SIGTERM para terminar o que estava fazendo.

| Como o programa foi iniciado | Tempo para parar | Terminou o trabalho? |
|---|---|---|
| `node` sem tratar o aviso | 10 s | não |
| `node` tratando o aviso | 2 s | sim |
| `npm start` em imagem Debian | 0,6 s | **não** |

- **O primeiro programa do container é especial.** Se ele não trata o SIGTERM, o aviso é ignorado.
  Resultado: espera os 10 s e morre à força.
- **Rápido não quer dizer certo.** O `npm start` no Debian para em 0,6 s, mas o programa morre sem
  terminar o trabalho.
- **A mesma receita muda conforme a imagem base.** Um comando que funciona no alpine pode falhar no Debian.
- **Regra prática:** use `CMD ["node", "api.js"]` (em forma de lista) e trate o SIGTERM no código.

### 3. O que acontece quando o banco ou a fila caem

| Situação | A API aceita pedidos? | O que acontece |
|---|---|---|
| Tudo normal | sim | 20 de 20 entregues |
| Fila caiu | **sim** | pedidos esperam no banco; dispatcher e worker reiniciam |
| Fila voltou | sim | tudo que estava esperando sai em 3 s |
| Banco caiu | não (erro 500) | API continua "viva", mas não "pronta" |
| Banco voltou | sim | tudo volta ao normal |

- **A API não depende da fila**, graças à outbox.
- **Dispatcher e worker não tentam se reconectar.** Se a conexão cai, eles fecham, e o sistema liga de
  novo. Menos código e menos lugar para erro.
- **Existem dois health checks diferentes:**
  - **vivo** (`/health/live`): "o programa está rodando?"
  - **pronto** (`/health/ready`): "consigo trabalhar agora?" (o banco responde?)
- **Na AWS, se o health check do container falha, a AWS mata o container.** Por isso o container usa o
  "vivo". Se usasse o "pronto", quando o banco caísse, a AWS mataria todas as APIs em loop, sem ganho
  nenhum. Quem usa o "pronto" é o balanceador, só para decidir para quem mandar pedidos.

### 4. Desligar o worker no meio do trabalho

O worker pegou 10 mensagens. Cada uma leva 3 s. Então desligamos ele.

| Como desligamos | Entregues antes de parar | Repetidas depois |
|---|---|---|
| SIGTERM, com 10 s de prazo | 10 de 10 | 0 |
| SIGTERM, com só 1 s de prazo | 0 de 10 | 10 |
| SIGKILL | 0 de 10 | 10 |

- **Com tempo suficiente, o worker termina tudo** e ninguém recebe nada repetido.
- **Prazo curto é igual a morte forçada.** As mensagens voltam para a fila e são feitas de novo.
- **Na AWS, esse prazo é o `stopTimeout`** (aqui 30 s, máximo 120 s). Ele precisa ser maior que o tempo
  do trabalho que está em andamento.
- **Trabalho repetido pode virar e-mail repetido** para a pessoa. A solução é mandar uma chave única
  para o serviço de e-mail, para ele ignorar repetidos.
- **Os números do painel do RabbitMQ atrasam alguns segundos.** Confie no banco e nos logs.

### 5. A infraestrutura na AWS (Terraform)

Peças usadas:

| Peça | Para que serve |
|---|---|
| **VPC** | Sua rede particular dentro da AWS. |
| **Subnet pública / privada** | Partes da rede. A pública fala com a internet; a privada não. |
| **ALB** (balanceador) | A porta de entrada. Divide os pedidos entre as cópias da API. |
| **ECS Fargate** | Roda containers sem você cuidar de servidores. |
| **RDS** | PostgreSQL que a AWS cuida para você. |
| **Amazon MQ** | RabbitMQ que a AWS cuida para você. |
| **ECR** | Onde as imagens ficam guardadas. |
| **Secrets Manager** | Um cofre de senhas. |
| **NAT** | Deixa a rede privada acessar a internet, só para sair (ninguém de fora entra). |
| **Security group** | Um firewall: regra de quem pode falar com quem. |

```mermaid
flowchart LR
  internet((internet)) --> ALB
  ALB --> API[api<br/>2 a 10 cópias]
  API --> RDS[(banco)]
  D[dispatcher] --> RDS
  W[worker] --> RDS
  D --> MQ{{fila}}
  W --> MQ
```

**Quem pode falar com quem:**

- internet → só o balanceador;
- balanceador → só a API;
- API, dispatcher e worker → banco;
- só dispatcher e worker → fila (a API não precisa, por causa da outbox).

**Como testamos sem conta na AWS:**

- **Plano offline:** o Terraform lista o que criaria (60 recursos) sem falar com a AWS.
- **14 testes com uma AWS de mentira** (`mock_provider`). Eles conferem regras importantes, por
  exemplo: "o banco não é público", "senhas não aparecem em texto aberto", "só o balanceador
  recebe tráfego da internet".
- **Testamos os testes.** Estragamos a infraestrutura de propósito, de 6 jeitos, e conferimos que
  algum teste falhou em cada caso:

| O que estragamos | Teste que pegou |
|---|---|
| API passa a falar com a fila | `api_nao_alcanca_broker` |
| senha do banco em texto aberto | `segredos_fora_do_environment` |
| balanceador usa o check "vivo" | `health_checks_separados` |
| banco público | `banco_privado_e_cifrado` |
| volta automática desligada | `deploy_com_rollback_automatico` |
| permissão para ler qualquer senha | `execucao_le_so_os_dois_segredos` |

**Surpresas:**

- **A AWS de mentira inventa valores aleatórios**, e o Terraform recusa alguns por formato errado.
  Tivemos que dar valores com formato real (por exemplo, endereços da AWS).
- **O Terraform não adivinha toda ordem de criação.** Em alguns lugares tivemos que dizer
  "crie isto antes" (`depends_on`).
- **Sem `ignore_changes`, cada atualização desfaz o ajuste automático** de número de cópias da API.
- **A senha da fila fica salva no arquivo de estado do Terraform.** A do banco não, porque a AWS cuida
  dela. Solução: guardar esse arquivo num lugar protegido.

---

## Decisões

| Decisão | Escolha | Por quê |
|---|---|---|
| Ferramenta de infraestrutura | Terraform | Dá para testar sem conta na AWS. |
| Onde rodar os containers | ECS Fargate | Mais simples que Kubernetes. Sem servidor para cuidar. |
| Imagens | Uma só para os 4 programas | Uma montagem, uma versão, tudo atualiza junto. |
| Criar tabelas | Programa separado (`migrate`), antes de atualizar | Evita várias cópias criando tabelas ao mesmo tempo. |
| Senhas | Vêm do cofre (Secrets Manager) | Não aparecem no console nem na configuração. |
| Versão da imagem | Nunca `latest` | Para voltar à versão anterior, ela precisa existir e não ter mudado. |
| Tipo de processador | ARM (Graviton) | Mais barato na AWS e é o mesmo do Mac. |

---

## O que não foi testado (precisa de conta na AWS)

- Se a versão `3.13` do RabbitMQ é aceita pela AWS.
- A conexão segura com o banco: hoje ela é cifrada, mas não confere quem é o servidor.
- A ordem exata em que a AWS desliga uma cópia da API.
- O custo de rodar o health check a cada 15 s.

## O que falta

- **Escalar os workers pelo tamanho da fila.** Hoje só a API aumenta e diminui sozinha (pelo uso de CPU).
- **Permissões mínimas.** Algumas permissões ainda são mais amplas do que precisam.
- **HTTPS**, acesso privado aos serviços da AWS (sem passar pelo NAT, que cobra por uso) e estado do
  Terraform guardado na nuvem.
- **Health check no worker.** Um worker travado (mas sem cair) ficaria "rodando" para sempre.
- **Mudanças de banco seguras durante uma atualização**, quando a versão nova e a antiga rodam juntas.

## Perguntas em aberto

- Se a fila oscila muito, os reinícios do dispatcher podem fazer a AWS achar que a versão nova está
  quebrada e voltar para a anterior sem motivo?
- Por que exatamente o `npm start` no Debian não passa o aviso de parada? Ler o código do npm para
  confirmar.
