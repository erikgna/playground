# Condições de corrida

30 pessoas tentam comprar 10 ingressos **ao mesmo tempo**. O que pode dar errado e 4 jeitos de corrigir.

---

## A ideia em 1 minuto

### O que é uma condição de corrida?

Quando o resultado depende de **quem chega primeiro**. Se a ordem for "azarada", o resultado fica errado.

Exemplo: você e um colega olham a geladeira juntos. Os dois veem "1 leite". Os dois vão pegar. Só existe um.

### Por que acontece numa API?

A API atende **várias requisições ao mesmo tempo**. Todas mexem na **mesma linha** do banco.

### O formato do bug: ler → decidir → gravar

```ts
const evento = await repo.findOne(1)     // 1. LER       10 ingressos
if (evento.disponiveis <= 0) throw ...   // 2. DECIDIR   "tem!"
evento.disponiveis -= 1                  //              calcula 9
await repo.save(evento)                  // 3. GRAVAR    grava 9
```

Cada linha está certa. O problema é o **tempo entre o passo 1 e o 3**. Nesse meio, outro pode ter mudado o valor.

### Os 2 bugs clássicos

**Lost update** (escrita perdida): dois leem 10, os dois gravam 9. Duas vendas, estoque baixou só 1.

```
Ana: lê 10
                 Bruno: lê 10
Ana: grava 9
                 Bruno: grava 9   <- apagou a escrita da Ana
```

**Check-then-act** (checar e depois agir): a conta é feita no banco, mas a checagem "tem ingresso?" usou um valor velho.

```
Resta 1 ingresso.
Ana: lê 1 -> "tem!"
                 Bruno: lê 1 -> "tem!"
Ana: 1 - 1 = 0
                 Bruno: 0 - 1 = -1   <- vendeu o que não existia
```

### As 4 correções

| Correção | Como funciona | Analogia |
|---|---|---|
| **UPDATE atômico** | A regra vai dentro do `UPDATE ... WHERE disponiveis > 0`. Checar e gravar viram 1 passo | Em vez de olhar e pegar, você só "tenta pegar" |
| **Lock pessimista** (`FOR UPDATE`) | Trava a linha antes de ler. Os outros esperam | Chave do banheiro: um por vez |
| **Lock otimista** (coluna `versao`) | Não trava. Na hora de gravar, confere se mudou. Se mudou, tenta de novo | "Alguém editou este documento, recarregue" |
| **`SERIALIZABLE`** | O banco percebe a corrida sozinho e cancela um. O cliente tenta de novo | Um juiz que anula a jogada |

---

## Como rodar

```bash
cd postgres/race-conditions
docker compose up -d
docker exec pg-race psql -U postgres -d shows -f /sql/01_setup.sql
./corrida.sh
```

| Arquivo | O que faz |
|---|---|
| `sql/01_setup.sql` | Cria a bilheteria e as 6 versões da compra. **Leia os comentários.** |
| `corrida.sh` | Dispara 30 compradores juntos contra cada versão e mostra o placar |
| `sql/02_passo_a_passo.sql` | A corrida em câmera lenta, com 2 terminais. Você controla cada passo |

Para o passo a passo, abra 2 terminais com:

```bash
docker exec -it pg-race psql -U postgres -d shows
```

> Cole um passo por vez. Deu errado? `ROLLBACK;` nos dois e rode o setup de novo.

---

## Resultado (30 pessoas, 10 ingressos)

| Versão | Vendas | Estoque final | Tentativas extras | Certo? |
|---|---|---|---|---|
| 1. ingênuo | **30** | **8** | 0 | Não. Lost update |
| 2. meio certo | **30** | **-20** | 0 | Não. Vendeu o que não tinha |
| 3. atômico | 10 | 0 | 0 | Sim. O mais rápido |
| 4. `FOR UPDATE` | 10 | 0 | 0 | Sim, mas todos esperam na fila |
| 5. otimista | 10 | 0 | ~178 | Sim, mas com muitas tentativas |
| 6. `SERIALIZABLE` | 10 | 0 | ~199 | Sim, mas com muitas tentativas |

Os números das versões 1, 5 e 6 mudam a cada vez. **Isso é típico de corrida**: depende da ordem. Por isso passa nos testes e quebra em produção.

O que aprender:
- **1 vs 2**: fazer a conta no banco não basta. A **decisão** também precisa ser no banco.
- **3 vs 4**: as duas certas, mas a 4 segura a trava por mais tempo. **Segure a trava o mínimo possível.**
- **5 e 6**: funcionam bem quando a disputa é **rara**. Aqui todos brigam pela mesma linha, então quase tudo colide.

---

## Qual escolher?

```
A regra cabe num único UPDATE ... WHERE?
 ├─ sim → UPDATE atômico. Use sempre que der.
 └─ não
     ├─ muita gente na mesma linha? → FOR UPDATE, com transação curta
     ├─ pouca disputa?              → lock otimista + tentar de novo
     └─ regras complexas demais?    → SERIALIZABLE + tentar de novo
```

### Armadilhas

- **Trava em memória (mutex) não serve com vários servidores.** Cada servidor tem a sua. Quem decide tem que ser o banco.
- **`FOR UPDATE` só funciona se todo mundo usar.**
- **Nunca segure trava chamando API externa.** Se ela demorar 5s, todos esperam 5s.
- **"Tentar de novo" precisa de limite** e de uma pequena espera entre tentativas.
- **Tentar de novo = refazer tudo**, desde a leitura.
- **Teste unitário não pega corrida.** Precisa disparar várias requisições juntas.

---

## Exercícios

1. Adicione `ALTER TABLE eventos ADD CHECK (disponiveis >= 0);` no setup. O que muda na versão 2?
2. Na versão 4, mova o `pg_sleep(0.1)` para antes do `FOR UPDATE`. Fica mais rápido? Por quê?
3. Mude para 11 compradores. Quantas tentativas extras as versões 5 e 6 fazem agora?

---

## Limpar

```bash
docker compose down
```
