# MVCC, locks e deadlocks

O que acontece quando **duas pessoas mexem nos mesmos dados ao mesmo tempo**.

Quase toda lição usa **dois terminais** lado a lado, como se fossem dois usuários.

---

## A ideia em 1 minuto

### Transação

Um bloco de comandos que acontece **inteiro ou nada**.

```sql
BEGIN;                                               -- começa
UPDATE contas SET saldo = saldo - 100 WHERE id = 1;  -- tira da Ana
UPDATE contas SET saldo = saldo + 100 WHERE id = 2;  -- põe no Bruno
COMMIT;                                              -- confirma (ou ROLLBACK para desfazer)
```

Se o servidor cair no meio, nada vale. O dinheiro não some.

### MVCC: o Postgres guarda versões

O Postgres **não sobrescreve** uma linha. Um `UPDATE` cria uma cópia nova e marca a antiga como velha.

```
Antes:    [ saldo=1000 ]

[A] faz UPDATE (sem COMMIT ainda):
          [ saldo=1000 ]  <- os outros ainda veem esta
          [ saldo=500  ]  <- só [A] vê esta
```

Por isso:
- Quem lê **nunca espera** quem escreve.
- `ROLLBACK` é instantâneo: é só jogar a cópia nova fora.
- As cópias velhas viram lixo. O `VACUUM` limpa.

### Lock

Duas pessoas **não podem alterar a mesma linha ao mesmo tempo**. A segunda espera a primeira terminar. O lock só é solto no `COMMIT` ou `ROLLBACK`.

### Isolamento: o que cada um enxerga

| Nível | O que vê |
|---|---|
| `READ COMMITTED` (padrão) | Uma "foto" nova a cada comando |
| `REPEATABLE READ` | Uma foto só, do começo ao fim da transação |
| `SERIALIZABLE` | Como se cada um rodasse sozinho, um de cada vez |

### Os bugs clássicos

| Nome | O que acontece |
|---|---|
| **Lost update** | Dois leem 1000, os dois gravam 1100. Um depósito some. |
| **Non-repeatable read** | Lê a mesma linha 2 vezes e vem valor diferente. |
| **Write skew** | Dois checam a mesma regra, cada um muda uma linha diferente, e juntos quebram a regra. |
| **Deadlock** | A espera B, B espera A. O banco mata um. |

---

## Como rodar

```bash
cd postgres/mvcc-locks
docker compose up -d
docker exec pg-mvcc psql -U postgres -d banco -f /sql/01_setup.sql
```

Abra **dois** terminais (três na lição 06), cada um com:

```bash
docker exec -it pg-mvcc psql -U postgres -d banco
```

Nos arquivos, cada passo diz o terminal e a ordem:

```sql
-- [A] passo 1:
-- [B] passo 2:
```

> **Não rode o arquivo inteiro.** Copie e cole passo a passo.
> A graça é ver um terminal **travar** esperando o outro.
>
> Deu errado? `ROLLBACK;` nos dois e rode o `01_setup.sql` de novo.

---

## As lições

| Arquivo | Assunto |
|---|---|
| `01_setup.sql` | Cria as tabelas |
| `02_mvcc.sql` | `UPDATE` cria uma linha nova. Leitor não espera |
| `03_read_committed.sql` | Lost update e 3 jeitos de corrigir |
| `04_repeatable_read.sql` | Foto única. Lost update vira erro |
| `05_serializable.sql` | Write skew (plantão médico) |
| `06_locks.sql` | Ver quem trava quem. Filas com `SKIP LOCKED`. `ALTER TABLE` perigoso |
| `07_deadlocks.sql` | Provocar e evitar deadlock |

---

## Para lembrar

1. `UPDATE` cria uma versão nova. Quem lê não espera.
2. **Lost update** é o bug mais comum: ler → calcular no código → gravar. Corrija com `saldo = saldo + 100` ou `FOR UPDATE`.
3. `REPEATABLE READ` e `SERIALIZABLE` trocam bug silencioso por **erro**. A aplicação precisa tentar de novo.
4. Lock só sai no fim da transação. **Nunca** chame API externa dentro de uma transação.
5. Antes de `ALTER TABLE` em produção: `SET lock_timeout = '3s'`.
6. Deadlock: trave sempre na mesma ordem (ex.: menor id primeiro).

---

## Exercícios

1. `[A]` soma 100 na conta 1 (sem commit). `[B]` multiplica por 2. `[A]` faz commit. Qual o saldo?
2. Escreva um loop que repete uma transação quando dá erro `40001` (máximo 3 vezes).

---

## Limpar

```bash
docker compose down
```
