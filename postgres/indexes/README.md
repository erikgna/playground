# Índices no Postgres

Por que uma busca é lenta, o que um índice muda e quando ele não ajuda.

---

## A ideia em 1 minuto

Pense num livro de 1.000 páginas. Você quer achar a palavra "MVCC".

- **Sem índice**: você lê o livro todo. No Postgres isso se chama **Seq Scan**.
- **Com índice**: você vai no índice do fim do livro, acha "MVCC → pág. 412" e pula direto. Isso é um **Index Scan**.

O índice é uma lista **ordenada** guardada à parte, que diz onde cada valor está na tabela.

### B-tree

É o tipo de índice padrão. Funciona como uma árvore:

```
           [ 50000 ]              topo
          /         \
   [ 25000 ]       [ 75000 ]      meio
    /     \         /     \
 [1..]  [25000..] [50000..] [75000..]   fim: aponta para as linhas
```

Para achar um valor, desce do topo até o fim. Com 2 milhões de linhas são só **3 passos**.

Como tudo está em ordem, o B-tree também serve para faixas (`<`, `>`, `BETWEEN`) e para `ORDER BY`.

### Planejador

Você escreve **o que** quer. O Postgres decide **como** buscar. Quem decide é o **planejador**: ele estima o custo de cada caminho e escolhe o mais barato.

### EXPLAIN

| Comando | Roda a busca? | Mostra |
|---|---|---|
| `EXPLAIN` | Não | O plano e as estimativas |
| `EXPLAIN ANALYZE` | **Sim** | O plano + os números reais |
| `EXPLAIN (ANALYZE, BUFFERS)` | **Sim** | Tudo + quantas páginas foram lidas |

> Cuidado: `EXPLAIN ANALYZE` em `DELETE`/`UPDATE` apaga/altera de verdade.
> Para testar: `BEGIN; EXPLAIN ANALYZE DELETE ...; ROLLBACK;`

### Como ler um plano

| Você vê | Quer dizer |
|---|---|
| `->` e recuo | Leia de dentro para fora |
| `cost=A..B` | Custo estimado. Só serve para comparar planos |
| `rows=` | Linhas que ele **acha** que vêm |
| `actual ... rows=` | Linhas que **realmente** vieram |
| `Index Cond` | Filtrou usando o índice (bom) |
| `Filter` + `Rows Removed` alto | Leu muita coisa à toa (falta índice) |
| `shared hit` / `read` | Páginas lidas da memória / do disco |

**Dica principal**: compare `rows` estimado com o real. Se a diferença for 10x ou mais, o planejador está decidindo errado.

### Jeitos de ler uma tabela

| Nome | O que faz | Bom para |
|---|---|---|
| `Seq Scan` | Lê tudo | Quando vai devolver boa parte da tabela |
| `Index Scan` | Índice → tabela, uma linha por vez | Poucas linhas |
| `Bitmap Heap Scan` | Marca as páginas certas e lê em ordem | Muitas linhas, mas não a maioria |
| `Index Only Scan` | Só o índice | Quando o índice já tem tudo que você pediu |

---

## Como rodar

Precisa de Docker.

```bash
cd postgres/indexes
docker compose up -d
docker exec -it pg-indexes psql -U postgres -d loja
```

Dentro do psql: `\i /sql/01_setup.sql` (e assim por diante).

> Dica: cole uma query por vez. Leia o comentário, rode, olhe o resultado.

---

## As lições

| Arquivo | Assunto |
|---|---|
| `01_setup.sql` | Cria 2 milhões de pedidos |
| `02_seq_scan_vs_index.sql` | Mesma busca sem e com índice |
| `03_range_and_order.sql` | Faixas e `ORDER BY`. Quando o índice é ignorado |
| `04_composite_index.sql` | Índice com 2 colunas. A ordem importa |
| `05_when_index_is_ignored.sql` | Armadilhas: `lower()`, `LIKE '%x'`, valores muito comuns |
| `06_index_only_scan.sql` | Responder só com o índice. Papel do `VACUUM` |
| `07_bad_estimates.sql` | Estatística velha = plano ruim. `ANALYZE` resolve |

---

## Resultados medidos

| Caso | Sem índice | Com índice |
|---|---|---|
| Pedidos de 1 cliente | ~40 ms | ~0,13 ms |
| 10 pedidos mais novos | ~85 ms | ~0,06 ms |
| Metade da tabela | ~92 ms | ~156 ms (**pior!**) |
| `lower(email) = ...` | ~118 ms | ~0,06 ms (índice de expressão) |

Seus números vão mudar. O que importa é a proporção.

---

## Para lembrar

1. Índice transforma "ler tudo" em "3 passos".
2. Índice **nem sempre ajuda**. Se a busca traz boa parte da tabela, ler tudo é mais rápido.
3. Em índice de 2 colunas: coluna com `=` primeiro, faixa/ordem depois.
4. Função na coluna (`lower(email)`) desliga o índice.
5. Todo índice deixa a escrita mais lenta. Apague os que ninguém usa.
6. Plano ruim do nada? Rode `ANALYZE`.

---

## Exercícios

1. `WHERE valor > 999` usa índice? E se criar um em `valor`?
2. `WHERE date(criado_em) = current_date`: reescreva para usar o índice.
3. Meça um `INSERT` de 100 mil linhas com 1 índice e com 5.

---

## Limpar

```bash
docker compose down
```
