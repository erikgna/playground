# POC: MVCC, locks, isolamento de transações e deadlocks

Checklist 2 do plano de estudos (Semanas 1–2, PostgreSQL avançado).

Objetivo: ver com os próprios olhos o que acontece quando **duas pessoas mexem nos mesmos dados
ao mesmo tempo**. Quase toda lição usa **dois terminais** abertos lado a lado, simulando dois
usuários (ou duas requisições da sua API) concorrendo.

---

## 1. Os conceitos antes da prática

### O que é uma transação?

Um bloco de comandos que acontece **inteiro ou nada**.

```sql
BEGIN;                                               -- abre a transação
UPDATE contas SET saldo = saldo - 100 WHERE id = 1;  -- tira da Ana
UPDATE contas SET saldo = saldo + 100 WHERE id = 2;  -- coloca no Bruno
COMMIT;                                              -- confirma tudo  (ou ROLLBACK para desfazer tudo)
```

Se o servidor cair entre os dois `UPDATE`, nenhum dos dois vale. O dinheiro não some.

Sem `BEGIN`, cada comando é uma transação sozinha (**autocommit**).

### O problema: concorrência

Sua API recebe 1.000 requisições por segundo. Muitas mexem nas mesmas linhas.
O banco precisa responder três perguntas:

1. Se alguém está **alterando** uma linha, quem está **lendo** vê o quê? → **MVCC**
2. Se dois querem **alterar a mesma linha**, quem vai primeiro? → **Locks**
3. Quanto uma transação **enxerga** do que as outras fazem? → **Níveis de isolamento**

E um efeito colateral dos locks: → **Deadlock**

### MVCC em uma imagem

O Postgres **nunca sobrescreve** uma linha. Um `UPDATE` cria uma versão nova e marca a antiga como morta:

```
Antes:          [ id=1 | saldo=1000 | criada pela tx 100 | morta pela tx -   ]

UPDATE pela tx 105 (ainda sem COMMIT):
                [ id=1 | saldo=1000 | criada pela tx 100 | morta pela tx 105 ]  <- quem não vê a tx 105 lê esta
                [ id=1 | saldo=500  | criada pela tx 105 | morta pela tx -   ]  <- a tx 105 lê esta
```

Cada transação tem uma **foto** (snapshot) dizendo quais transações já tinham feito commit quando
ela começou. Com essa foto, ela escolhe qual versão enxergar.

Consequências:

| Fato | Por quê |
|---|---|
| Leitor nunca espera escritor | Ele lê a versão antiga |
| `ROLLBACK` é instantâneo | É só esquecer a versão nova |
| Tabelas com muito `UPDATE` incham | Versões mortas ficam no disco até o `VACUUM` limpar |

### Locks em uma frase

Duas transações **não podem criar a próxima versão da mesma linha ao mesmo tempo**. A segunda
espera a primeira terminar (`COMMIT` ou `ROLLBACK`). O lock só é liberado **no fim da transação**.

### Níveis de isolamento

| Nível | A foto é tirada... | Uso típico |
|---|---|---|
| `READ COMMITTED` (padrão) | A cada **comando** | Quase tudo |
| `REPEATABLE READ` | No 1º comando, vale a **transação inteira** | Relatórios consistentes, backups |
| `SERIALIZABLE` | Igual ao anterior + detecta conflitos de leitura | Regras de negócio que dependem de várias linhas |

### Os bugs de concorrência (nomes que caem em entrevista)

| Nome | O que acontece |
|---|---|
| **Dirty read** | Ler dado que outro ainda não confirmou. **Nunca acontece no Postgres.** |
| **Non-repeatable read** | Ler a mesma linha 2x na transação e vir valor diferente. |
| **Phantom read** | Repetir uma consulta e aparecer uma linha nova. |
| **Lost update** | Dois leem 1000, os dois gravam 1100. Um depósito some. |
| **Write skew** | Dois leem a mesma regra, cada um altera uma linha **diferente**, juntos quebram a regra. |
| **Deadlock** | A espera B, B espera A. O banco mata um. |

---

## 2. Subindo o ambiente

Requisito: Docker.

```bash
cd postgres/mvcc-locks
docker compose up -d
docker exec pg-mvcc psql -U postgres -d banco -f /sql/01_setup.sql
```

Postgres 16 na porta `5434`, banco `banco`, usuário/senha `postgres`/`postgres`.

Abra **dois** (na lição 06, **três**) terminais lado a lado, cada um com:

```bash
docker exec -it pg-mvcc psql -U postgres -d banco
```

Nos arquivos, cada passo está marcado com o terminal e a ordem:

```sql
-- [A] passo 1:
BEGIN;
...
-- [B] passo 2:
...
```

> **Não rode os arquivos com `\i`**. Copie e cole passo a passo, no terminal indicado, na ordem dos números.
> A graça é ver um terminal **travar** esperando o outro, e destravar quando o outro faz `COMMIT`.
>
> Se algo der errado no meio, rode `ROLLBACK;` nos dois terminais e o `01_setup.sql` de novo.

---

## 3. As lições (rode na ordem)

| Arquivo | Terminais | O que você aprende |
|---|---|---|
| `01_setup.sql` | 1 | Cria as tabelas `contas`, `plantao` e `fila_emails`. |
| `02_mvcc.sql` | 1 e 2 | Colunas escondidas `xmin`, `xmax`, `ctid`. `UPDATE` cria linha nova. Dead tuples e `VACUUM`. Leitor não espera escritor. |
| `03_read_committed.sql` | 2 | Non-repeatable read. **Lost update** e 3 formas de corrigir: conta no SQL, `FOR UPDATE`, versão otimista. |
| `04_repeatable_read.sql` | 2 | Foto única por transação. Lost update vira erro `40001`. Phantom read não acontece no Postgres. |
| `05_serializable.sql` | 2 | **Write skew** (plantão médico). `REPEATABLE READ` deixa passar, `SERIALIZABLE` bloqueia. |
| `06_locks.sql` | 3 | Ver quem bloqueia quem (`pg_stat_activity`, `pg_locks`). `NOWAIT`, `lock_timeout`, `SKIP LOCKED` (filas). O `ALTER TABLE` que trava até `SELECT`. |
| `07_deadlocks.sql` | 2 | Provocar um deadlock, ler o erro e o log. Corrigir travando sempre na mesma ordem. |

---

## 4. O que foi observado nesta máquina

Todos os cenários foram executados com duas sessões `psql` reais em paralelo:

| Cenário | Resultado |
|---|---|
| `[A]` faz `UPDATE` sem commit, `[B]` lê | `[B]` respondeu na hora com o valor antigo (1000). `ctid` diferente e `xmax` = id da transação de `[A]`. |
| Lost update, `READ COMMITTED`, conta feita na aplicação | Saldo final 1100 em vez de 1200. Nenhum erro. |
| Lost update, `REPEATABLE READ` | `[B]`: `could not serialize access due to concurrent update` |
| Write skew, `REPEATABLE READ` | Os dois médicos saíram. Regra violada sem erro. |
| Write skew, `SERIALIZABLE` | `[B]`: `could not serialize access due to read/write dependencies among transactions` |
| Transferências cruzadas 1→2 e 2→1 | `deadlock detected` em ~1s, uma das transações abortada. |
| `SKIP LOCKED` com 2 workers | Worker A pegou ids 1, 2, 3. Worker B pegou 4, 5, 6. Ninguém esperou. |
| `[A]` lendo + `[B]` `ALTER TABLE` + `[C]` `SELECT` | O `SELECT` de `[C]` travou atrás do `ALTER TABLE`. |

---

## 5. Resumo para levar para entrevista

1. **MVCC**: `UPDATE` = nova versão da linha. Leitor não bloqueia escritor e vice-versa.
   O preço são as versões mortas, limpas pelo `VACUUM`. Transação longa aberta impede o `VACUUM`
   de limpar, porque alguém ainda pode precisar da versão antiga.
2. **Padrão é `READ COMMITTED`**: cada comando vê o que já tem commit. Protege de dirty read, só isso.
3. **Lost update** é o bug mais comum: ler → calcular no código → gravar. Corrija com `saldo = saldo + x`,
   `SELECT ... FOR UPDATE`, ou coluna de versão.
4. **`REPEATABLE READ` e `SERIALIZABLE` trocam bug silencioso por erro `40001`**. Exigem retry na aplicação.
5. **Write skew** só o `SERIALIZABLE` (ou `FOR UPDATE` nas linhas lidas) resolve.
6. **Lock só sai no `COMMIT`/`ROLLBACK`**. Nunca faça chamada HTTP, envio de email ou espera de fila
   dentro de uma transação. `idle in transaction` em produção é alerta.
7. **Migrations**: `SET lock_timeout` antes de `ALTER TABLE`, senão um DDL esperando derruba as leituras.
8. **Deadlock**: travar sempre na mesma ordem. Ainda assim, tratar `40P01` com retry.
9. **Diagnóstico**: `pg_stat_activity` + `pg_blocking_pids(pid)` mostram quem bloqueia quem.

---

## 6. Exercícios para fixar

Tente prever o resultado **antes** de rodar:

1. Em `READ COMMITTED`, `[A]` faz `BEGIN; UPDATE contas SET saldo = saldo + 100 WHERE id = 1;` e `[B]`
   faz `UPDATE contas SET saldo = saldo * 2 WHERE id = 1;`. `[A]` faz commit. Qual o saldo final? E se `[A]` fizer `ROLLBACK`?
2. Abra uma transação `REPEATABLE READ` em `[A]`, faça um `SELECT` e deixe aberta. Em `[B]`, rode 1.000
   `UPDATE`s e um `VACUUM VERBOSE contas`. Quantas linhas mortas ele conseguiu remover? Por quê?
3. Refaça o cenário 1 da lição 07 com 3 terminais formando um ciclo A→B→C→A.
4. Implemente a transferência da lição 07 como função em SQL (`CREATE FUNCTION transferir(de, para, valor)`)
   que sempre trava na ordem certa, independente de quem é origem ou destino.
5. Na sua linguagem favorita, escreva um loop que executa uma transação `SERIALIZABLE` e repete
   quando recebe o erro `40001`, com no máximo 3 tentativas.

---

## 7. Limpeza

```bash
docker compose down
```
