# Retries, duplicatas e falhas parciais

Como lidar com 3 problemas que andam sempre juntos.

> Antes, faça a POC `postgres/idempotency`. Aqui a chave de idempotência já é usada sem explicação.

---

## Os 3 problemas

| Problema | O que é |
|---|---|
| **Retry** | Tentar de novo algo que falhou |
| **Duplicata** | A mesma ação chegando 2 ou mais vezes |
| **Falha parcial** | Uma ação de vários passos que para no meio |

Eles se puxam:

```
falha parcial → alguém tenta de novo (retry)
retry         → gera duplicata
duplicata     → precisa ser inofensiva (idempotência)
```

---

## A ideia principal: timeout = "não sei"

```
App ── cobrar ──X           servidor nunca recebeu
App ── cobrar ──► cobrou ──X  servidor cobrou, resposta se perdeu
```

Para o app, os dois casos parecem **iguais**: um timeout. Ele não sabe se cobrou.

Então só dá para tentar de novo **se repetir for seguro**. Por isso retry e idempotência andam juntos.

Resultado do `retry.sh`:

| Cenário | Pagamentos | Saldo |
|---|---|---|
| Retry **sem** chave | **2** | 800 (cobrou 2x) |
| Retry **com** chave | **1** | 900 |

---

## Retry: quando e como

### Repetir ou não?

| Erro | Repetir? | Por quê |
|---|---|---|
| Timeout, `500`, `502`, `503` | Sim | Pode ser passageiro |
| `429` (muitas requisições) | Sim, esperando | Você está rápido demais |
| `400`, `404`, `422`, `402` | **Não** | O problema está no pedido. Vai dar o mesmo erro |
| Deadlock no banco | Sim, a transação toda | O banco cancelou para você repetir |

### Quanto esperar

```
tentativa:  1     2      3      4      5
espera:       100ms 200ms  400ms  800ms     (dobra a cada vez)
```

- **Dobrar a espera** dá tempo para o servidor se recuperar.
- **Sortear um pouco** (jitter): se 1000 clientes esperam o mesmo tempo, voltam juntos e derrubam o servidor de novo.
- **Ter limite**: nunca repita para sempre.

### Em qual lugar?

```
App → API → Serviço A → Serviço B
3x    3x      3x       = até 27 chamadas por clique
```

Faça retry **em um lugar só**. Os outros falham rápido.

---

## Duplicatas

De onde vêm: retry, clique duplo, fila que entrega de novo.

> Filas entregam "pelo menos uma vez". Às vezes, duas. Quem recebe precisa aguentar.

| Ferramenta | Onde usar |
|---|---|
| Chave de idempotência | Entrada da API |
| Tabela de mensagens já processadas (**inbox**) | Quem consome a fila |
| `UPDATE ... WHERE status = 'esperado'` | Mudança de estado. "0 linhas" = já foi feito |
| Gravar o estado final (`status = 'pago'`) em vez de somar (`total + 10`) | Sempre que der |

**Regra do inbox**: marcar a mensagem e fazer o efeito na **mesma transação**.

| Ordem | Se cair no meio |
|---|---|
| Marca, depois faz | Mensagem **perdida** |
| Faz, depois marca | Efeito **duplicado** |
| Os dois juntos | Tudo ou nada. Certo |

---

## Falhas parciais

### Tudo no mesmo banco? Use transação.

| Sem transação | Com transação |
|---|---|
| Cobrou, estoque falhou. Dinheiro "sumiu", sem erro visível | Estoque falhou, tudo desfeito. Pode repetir |

### Um passo é externo (ex.: cartão de crédito)?

O `ROLLBACK` não desfaz a cobrança no serviço externo. Então divide em passos:

```
1. pedido: criado → pagando          (banco)
2. cobra o cartão                    (externo)
3. pedido: pagando → pago + estoque  (banco)
```

| Peça | Para quê |
|---|---|
| Estado `pagando` | Mostra que "comecei e não terminei" |
| Chave fixa (`pedido-1`) no serviço externo | Repetir a cobrança é seguro |
| Job de recuperação | Acha pedidos parados e termina |
| Compensação (estorno) | Quando não dá para seguir, desfaz |

**Grave o estado final por último.** Enquanto está `pagando`, alguém ainda pode terminar.

---

## Checklist para qualquer operação nova

1. E se ela for chamada 2 vezes? (Vai ser.)
2. Qual é a chave de idempotência? Quem cria?
3. Tem vários passos no mesmo banco? Use transação.
4. Tem passo externo? Estado intermediário + chave fixa + job de recuperação + compensação.
5. Só repita erros passageiros. Com limite e espera crescente.

---

## Como rodar

```bash
cd postgres/retries-falhas-parciais
docker compose up -d
docker exec pg-retries psql -U postgres -d loja -f /sql/01_setup.sql
./retry.sh
```

Terminal interativo (abra 2 nas lições com `[A]` e `[B]`):

```bash
docker exec -it pg-retries psql -U postgres -d loja
```

> Cole passo a passo. Deu errado? `ROLLBACK;` e rode o setup de novo.

| Arquivo | Assunto |
|---|---|
| `sql/01_setup.sql` | Tabelas e funções. **Leia os comentários** |
| `retry.sh` | Rede que falha, espera crescente, quando desistir |
| `sql/02_falha_parcial_no_banco.sql` | Checkout sem e com transação |
| `sql/03_duplicatas_na_fila.sql` | Mensagem repetida e o inbox |
| `sql/04_falha_parcial_externa.sql` | Servidor cai no meio, job de recuperação, estorno |

---

## Exercícios

1. No `retry.sh`, use `volta volta volta volta volta`. Quantos pagamentos? O app sabe que cobrou?
2. Na lição 04, use `gen_random_uuid()` como chave em vez de `'pedido-1'`. Quantas cobranças ficam?
3. Na lição 04, marque `cancelado` antes do estorno e simule a queda no meio. O que acontece?

---

## Limpar

```bash
docker compose down
```
