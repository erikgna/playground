# POC: Índices B-tree, planos de execução e EXPLAIN ANALYZE

Checklist 1 do plano de estudos (Semanas 1–2, PostgreSQL avançado).

Objetivo: ver com os próprios olhos **por que** uma query é lenta, **o que** um índice muda,
e **quando** um índice não ajuda. Cada arquivo SQL é uma lição comentada linha a linha.

---

## 1. Os conceitos antes da prática

### O que é um índice?

Imagine um livro de 1.000 páginas e você quer achar onde aparece "MVCC".

- **Sem índice**: você lê o livro inteiro, página por página. Isso é um **Seq Scan**.
- **Com índice**: você vai no índice remissivo no fim do livro, que está em **ordem alfabética**,
  acha "MVCC → página 412" e pula direto. Isso é um **Index Scan**.

O índice é uma estrutura **separada** da tabela, que guarda uma cópia ordenada de uma coluna
e, para cada valor, o endereço da linha na tabela.

### O que é um B-tree?

É o tipo de índice padrão do Postgres (`CREATE INDEX` sem especificar tipo = B-tree).
É uma árvore balanceada:

```
                    [ 50000 ]                         raiz
                   /         \
         [ 25000 ]             [ 75000 ]              galhos
         /       \             /       \
  [1..24999] [25000..49999] [50000..74999] [75000..]  folhas (com o endereço das linhas)
     <->          <->            <->                  folhas ligadas entre si
```

- Para achar um valor: desce da raiz até a folha. Com 2 milhões de linhas são **3 níveis**.
  Ou seja, 3 leituras em vez de 22 mil páginas.
- As folhas são **ordenadas e ligadas**, então o B-tree também serve para faixas
  (`BETWEEN`, `<`, `>`) e para `ORDER BY` sem precisar ordenar.

### O que é o planejador e o plano de execução?

SQL diz **o que** você quer, não **como** buscar. Quem decide o "como" é o **planejador**
(query planner). Ele calcula vários caminhos possíveis, estima o custo de cada um usando
**estatísticas** da tabela, e escolhe o mais barato. Esse caminho escolhido é o **plano de execução**.

### EXPLAIN vs EXPLAIN ANALYZE

| Comando | Executa a query? | Mostra |
|---|---|---|
| `EXPLAIN` | Não | O plano e as **estimativas** |
| `EXPLAIN ANALYZE` | **Sim** | O plano, as estimativas **e os números reais** |
| `EXPLAIN (ANALYZE, BUFFERS)` | **Sim** | Tudo acima + quantas páginas de 8 KB foram lidas |

> `EXPLAIN ANALYZE` em `DELETE`/`UPDATE` **altera os dados de verdade**.
> Para testar com segurança: `BEGIN; EXPLAIN ANALYZE DELETE ...; ROLLBACK;`

### Como ler um plano (cola rápida)

```
Bitmap Heap Scan on pedidos  (cost=4.59..86.94 rows=21 width=56) (actual time=0.033..0.115 rows=20 loops=1)
  Recheck Cond: (cliente_id = 4242)
  Buffers: shared hit=11 read=12
  ->  Bitmap Index Scan on idx_pedidos_cliente  (cost=0.00..4.58 rows=21) (actual time=0.018..0.018 rows=20 loops=1)
        Index Cond: (cliente_id = 4242)
Execution Time: 0.126 ms
```

| Pedaço | Significado |
|---|---|
| Indentação / `->` | Lê-se **de dentro para fora**. O nó mais indentado roda primeiro. |
| `cost=A..B` | Custo **estimado**, em unidade inventada. A = até a 1ª linha, B = total. Só serve para comparar planos. |
| `rows=21` (no 1º parêntese) | Quantas linhas o planejador **acha** que vêm. |
| `actual time=X..Y` | Milissegundos **reais**. |
| `rows=20` (no `actual`) | Quantas linhas **realmente** vieram. |
| `loops=3` | Quantas vezes o nó rodou. Total real = `rows × loops`. |
| `Index Cond` | Condição resolvida **dentro do índice**. Bom sinal. |
| `Filter` | Condição testada **linha a linha** depois de ler. Se vier com `Rows Removed by Filter` alto, falta índice. |
| `shared hit` | Páginas que estavam em memória (cache). |
| `read` | Páginas lidas do disco. |

**A regra de ouro**: compare `rows` estimado com `actual rows`. Diferença de 10x ou mais
significa que o planejador está decidindo com informação errada.

### Os tipos de leitura que você vai ver

| Nó | O que faz | Bom quando |
|---|---|---|
| `Seq Scan` | Lê a tabela inteira | A query retorna boa parte da tabela |
| `Index Scan` | Índice → tabela, linha a linha | Poucas linhas |
| `Bitmap Index Scan` + `Bitmap Heap Scan` | Índice → mapa das páginas → lê páginas em ordem | Muitas linhas, mas não a maioria |
| `Index Only Scan` | Só o índice, nem toca na tabela | Todas as colunas pedidas estão no índice |

---

## 2. Subindo o ambiente

Requisito: Docker.

```bash
cd postgres/indexes
docker compose up -d
```

Postgres 16 na porta `5433`, banco `loja`, usuário/senha `postgres`/`postgres`.
A pasta `sql/` fica montada dentro do container em `/sql`.

Para abrir um terminal SQL interativo:

```bash
docker exec -it pg-indexes psql -U postgres -d loja
```

Dentro do `psql`, rode uma lição com `\i /sql/02_seq_scan_vs_index.sql`.

Ou rode direto do seu terminal:

```bash
docker exec pg-indexes psql -U postgres -d loja -f /sql/01_setup.sql
```

> Dica: no começo, rode as lições **query por query** no psql interativo (copiar e colar),
> lendo o comentário antes e o plano depois. Rodar o arquivo inteiro de uma vez é mais rápido,
> mas você aprende menos.

---

## 3. As lições (rode na ordem)

| Arquivo | O que você aprende |
|---|---|
| `01_setup.sql` | Cria 2 milhões de pedidos. Páginas de 8 KB. O que é `ANALYZE` (estatísticas). |
| `02_seq_scan_vs_index.sql` | `EXPLAIN` vs `EXPLAIN ANALYZE`. Seq Scan → Bitmap Scan → Index Scan. Altura da árvore. Cache frio vs quente. |
| `03_range_and_order.sql` | B-tree é ordenado: `ORDER BY ... LIMIT` sem `Sort`. Por que o planejador **ignora** o índice em faixas grandes. Como forçar o índice para validar a decisão. |
| `04_composite_index.sql` | Índice com várias colunas. Regra do prefixo à esquerda (lista telefônica). Ordem certa das colunas. |
| `05_when_index_is_ignored.sql` | Armadilhas: baixa seletividade, função na coluna (`lower`, `date`), `LIKE '%x'`. Soluções: índice parcial, índice de expressão, `text_pattern_ops`. |
| `06_index_only_scan.sql` | `INCLUDE` / covering index. Por que o `VACUUM` e o visibility map decidem se o Index Only Scan acontece. |
| `07_bad_estimates.sql` | Estatísticas desatualizadas → estimativa 1 linha, realidade 300 mil. `ANALYZE` conserta. Como achar índices nunca usados. |

---

## 4. O que foi medido nesta máquina

Resultados reais da execução das lições (2 milhões de linhas, 178 MB de tabela):

| Cenário | Sem índice | Com índice |
|---|---|---|
| `WHERE cliente_id = 4242` | Parallel Seq Scan, ~40 ms, ~22.700 páginas | Bitmap Heap Scan, ~0,13 ms, ~23 páginas |
| `ORDER BY criado_em DESC LIMIT 10` | Seq Scan + Sort, ~85 ms | Index Scan Backward, ~0,06 ms |
| `WHERE criado_em >= now() - 365 days` (50% da tabela) | Seq Scan, ~92 ms | Índice forçado: ~156 ms (**pior**) |
| `WHERE lower(email) = ...` | Seq Scan, ~118 ms (mesmo com índice em `email`) | Índice de expressão, ~0,06 ms |
| Covering index, 2.023 linhas | Bitmap Heap Scan, ~1.960 páginas | Index Only Scan após VACUUM, 14 páginas |
| Status novo sem `ANALYZE` | Estimou **1** linha, vieram **300.000** | Após `ANALYZE`: estimou 297.083 |

Seus números vão variar conforme a máquina. O que importa é a **proporção** e o **tipo de nó** no plano.

---

## 5. Resumo para levar para entrevista

1. Índice B-tree transforma busca de O(n) em O(log n): 3 níveis para 2 milhões de linhas.
2. Índice **não é sempre melhor**. Se a query retorna grande parte da tabela, Seq Scan ganha,
   porque leitura sequencial é mais barata que leitura aleatória.
3. Em índice composto, a ordem das colunas importa: `=` primeiro, faixa/`ORDER BY` depois.
4. Função ou conversão de tipo na coluna desliga o índice. Reescreva a query ou crie índice de expressão.
5. Todo índice custa disco e deixa escrita mais lenta. Remova os que `pg_stat_user_indexes` mostra sem uso.
6. Ao ler `EXPLAIN ANALYZE`, procure: `Seq Scan` em tabela grande, `Rows Removed by Filter` alto,
   e diferença grande entre `rows` estimado e `actual rows`.
7. Plano ruim "do nada" costuma ser estatística velha. `ANALYZE` depois de cargas grandes.

---

## 6. Exercícios para fixar

Tente responder **antes** de rodar, depois confira com `EXPLAIN ANALYZE`:

1. `SELECT * FROM pedidos WHERE valor > 999;` usa índice? E se você criar um em `valor`?
2. Com o índice `(cliente_id, criado_em)`, a query `WHERE cliente_id = 10 ORDER BY valor` precisa de `Sort`? Por quê?
3. `WHERE date(criado_em) = current_date` — reescreva para usar o índice em `criado_em`.
4. Rode `UPDATE pedidos SET valor = valor + 1 WHERE cliente_id BETWEEN 1000 AND 1100;` e repita a
   query da lição 06. O que acontece com `Heap Fetches`? E depois de um `VACUUM`?
5. Meça o tempo de `INSERT` de 100 mil linhas com 1 índice e com 5 índices na tabela.

---

## 7. Limpeza

```bash
docker compose down
```
