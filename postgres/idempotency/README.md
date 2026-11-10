# Idempotência com chave única

Como evitar cobrar o cliente **duas vezes** quando ele repete o pedido.

---

## A ideia em 1 minuto

### Idempotente

Fazer **1 vez ou 10 vezes dá o mesmo resultado**.

| Ação | Idempotente? |
|---|---|
| Apertar o botão do elevador | Sim. 5 apertos não chamam 5 elevadores |
| `saldo = 500` | Sim |
| `saldo = saldo - 100` | **Não**. Cada vez tira mais 100 |
| Criar um pagamento | **Não**. Cada vez cria outro |

Em HTTP, `POST` **não** é idempotente. E é ele que cria pagamentos.

### O problema: o cliente tenta de novo

```
App                    Servidor             Banco
 | POST pagar R$100 --> | cobra -----------> | saldo 900
 |  <---X resposta se perdeu (wifi caiu)
 |
 | "não sei se deu certo, vou tentar de novo"
 | POST pagar R$100 --> | cobra -----------> | saldo 800  <- cobrou 2x
```

O app **não sabe** se deu certo. Então o **servidor** precisa reconhecer a repetição.

### A solução: chave de idempotência

1. O **app** cria um código único (UUID) para "quero pagar este pedido".
2. Manda o **mesmo código** em todas as tentativas.
3. O **servidor** guarda o código e a resposta.
4. Se o código chegar de novo, devolve a resposta guardada. Não cobra de novo.

```
POST /pagamentos
Idempotency-Key: 7f3c9e2a-...
```

Stripe, PayPal e outros fazem assim.

### Por que "olhar antes" não funciona?

```ts
if (await jaExiste(chave)) return
await cobrar()
```

Com 2 requisições **ao mesmo tempo**, as duas olham, as duas veem "não existe", as duas cobram.

A solução é deixar o **banco** decidir: a chave fica numa coluna `UNIQUE`. Só **um** consegue inserir. O outro espera e depois recebe a resposta do primeiro.

### Os 4 ingredientes

| O quê | Para quê |
|---|---|
| Chave `UNIQUE` | Só um ganha, mesmo em paralelo |
| Chave e cobrança na **mesma transação** | Ou grava tudo, ou nada |
| Resposta guardada com a chave | A repetição recebe a mesma resposta |
| "Impressão digital" (hash) dos dados | Detecta a mesma chave com dados diferentes |

---

## Como rodar

```bash
cd postgres/idempotency
docker compose up -d
docker exec pg-idempotency psql -U postgres -d loja -f /sql/01_setup.sql
```

Para lições com 2 terminais, abra cada um com:

```bash
docker exec -it pg-idempotency psql -U postgres -d loja
```

> Cole passo a passo. Deu errado? `ROLLBACK;` nos dois e rode o setup de novo.

---

## As lições

| Arquivo | Assunto |
|---|---|
| `sql/01_setup.sql` | Tabelas e as 3 versões da cobrança. **Leia os comentários** |
| `sql/02_o_problema.sql` | Repetir o pedido cobra 2 vezes |
| `sql/03_verificar_antes.sql` | "Olhar antes" quebra com 2 ao mesmo tempo |
| `sql/04_chave_unica.sql` | A solução, em vários cenários |
| `rajada.sh` | 10 cobranças iguais ao mesmo tempo, nas 3 versões |

---

## Resultado do `rajada.sh` (10 pedidos iguais de R$100)

| Versão | Pagamentos | Saldo | Certo? |
|---|---|---|---|
| sem chave | 10 | 0 | Não |
| olhar antes | 10 | 0 | Não |
| chave única | **1** | **900** | Sim |

---

## E se tiver uma API externa no meio?

Aqui tudo acontece dentro do banco. Na vida real, cobrar é chamar um serviço externo (ex.: Stripe). Isso **não pode** ficar dentro de uma transação.

Então vira 3 passos:

```
1. grava a chave como "processando"
2. chama o serviço externo (passando a mesma chave)
3. grava "concluído" e a resposta
```

| Situação | O que fazer |
|---|---|
| Repetição chega e está "processando" | Responder "ainda processando, tente depois" |
| Servidor caiu no meio | Depois de um prazo, consultar o serviço externo antes de cobrar de novo |
| Serviço externo deu timeout | Você **não sabe** se cobrou. Tente de novo com a mesma chave |
| Tabela de chaves cresce sem parar | Apagar chaves com mais de 24h |

---

## Para lembrar

1. Repetições **sempre** acontecem (rede, clique duplo, timeout).
2. Quem cria a chave é o **cliente**, antes da 1ª tentativa.
3. "Olhar e depois inserir" **não é seguro** com várias requisições juntas.
4. Deixe o banco decidir com `UNIQUE` + `ON CONFLICT DO NOTHING`.
5. Mesma chave = mesma resposta. Sempre. Até para erros.

---

## Exercícios

1. Na versão 2, adicione `CREATE UNIQUE INDEX ON pagamentos (chave);`. O que os 9 perdedores recebem?
2. Escreva um SQL que apaga chaves com mais de 24h. Que índice ele precisa?

---

## Limpar

```bash
docker compose down
```
