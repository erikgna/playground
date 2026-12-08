# 2. Chain of Thought vs Tree of Thoughts

Pré-requisitos: lição [1](01-react.md) e o tópico [13](../ai-engineer/13-reasoning.md) do AI Engineer (raciocínio nativo). Código da lição: [`02-tree-of-thought/tot.ts`](02-tree-of-thought/tot.ts)

Roadmap: *Prompt Engineering → Chain of Thought (CoT)*, *Tree-of-Thought*, *Reasoning vs Standard Models*.

## A ideia em uma frase

O **CoT** faz o modelo seguir **um** caminho de raciocínio do começo ao fim. O **ToT** ([Yao et al., 2023](https://arxiv.org/abs/2305.10601)) transforma o raciocínio numa **busca**: o modelo propõe vários próximos passos, avalia quais ainda prometem, e o código descarta o resto e volta atrás quando um caminho morre.

> Analogia: o CoT é fazer um labirinto de caneta, sem tirar do papel. O ToT é fazer de lápis: você testa três corredores, vê que dois dão em parede, apaga e segue pelo terceiro.

```
 CoT (um caminho)                    ToT (busca em largura, B = 3)

 [4 9 10 13]                         [4 9 10 13]
     │                      PROPOR ┌──────┼──────┬──────┐
 13-9 = 4                        [9 13 6] [4 9 3] [4 13 19] [9 10 52]
     │                      AVALIAR  talvez  talvez   talvez  impossível ✂
 10-4 = 6                    PODAR     │        │        │
     │                          [6 4] [9 10 ..] [..]   ...
 4*6 = 24 ✓   (ou ✗, e acabou)        │
                                    [24] ✓
```

---

## 2.1 O problema: um teste com gabarito

O jogo do 24 (o mesmo do artigo do ToT): 4 números, cada um usado uma vez, `+ - * /` e parênteses, resultado exatamente 24. Foi escolhido porque **o código verifica a resposta**: sem juiz, sem opinião.

`npm run resolver` (sem API) resolve por força bruta e mostra o tamanho do problema:

```
puzzle         estados  soluções  exemplo
4 9 10 13         4565         8  4 - 10 = -6 | 9 - 13 = -4 | -6 * -4 = 24
1 1 4 6           4513        90  1 - 1 = 0 | 4 * 6 = 24 | 0 + 24 = 24
1 3 4 6           4565         1  3 / 4 = 3/4 | 1 - 3/4 = 1/4 | 6 / 1/4 = 24
3 3 8 8           4453         1  8 / 3 = 8/3 | 3 - 8/3 = 1/3 | 8 / 1/3 = 24
2 3 5 12          4565         1  5 / 2 = 5/2 | 3 - 5/2 = 1/2 | 12 / 1/2 = 24
1 2 3 4           4557        61  1 + 2 = 3 | 3 + 3 = 6 | 4 * 6 = 24
1 1 1 1           4141         0  (sem solução)
```

Duas lições já aqui:

- **~4.500 estados** para 4 números. Um computador olha todos em milissegundos. O ToT não compete com isso: ele serve para problemas em que **não dá para escrever o gerador de estados nem o verificador em código** (planejar um texto, uma prova, um plano de migração).
- **Os difíceis têm uma solução só, e ela passa por frações** (`8/3`, `1/4`). Por isso o código usa frações exatas: com `number`, `8/(3-8/3)` dá `23.999999999999996`.

---

## 2.2 CoT: pensar antes de responder

A diferença entre "pense passo a passo" no prompt e o thinking nativo (onde fica o raciocínio, como se controla com `effort`, quanto custa) está no [tópico 13.1](../ai-engineer/13-reasoning.md) do AI Engineer. Aqui o que importa é que o CoT, nos dois jeitos, segue **um caminho só**.

No código, `npm run cot` usa o Haiku com o raciocínio escrito na resposta e a expressão na última linha. `npm run direto` usa o Opus com structured output: o raciocínio fica no thinking e a resposta vem só com a expressão.

---

## 2.3 ToT: quem faz o quê

O ToT é um **algoritmo de busca clássico** (BFS ou DFS) em que só duas peças são chamadas ao modelo (gerar e avaliar); o resto é código:

| Peça | Quem faz no código | Por quê |
|---|---|---|
| **Gerar** (propor próximos passos) | Modelo (Haiku), structured output, até 5 passos | É a parte "criativa" |
| **Aplicar o passo** (fazer a conta) | **Código** (frações exatas) | Modelo erra conta; código não |
| **Validar o passo** | **Código**: o número existe no estado? | O modelo às vezes propõe usar um número que não sobrou |
| **Tirar repetidos** | **Código**: estados iguais viram um | `[6 4]` pode vir de vários caminhos |
| **Avaliar** (ainda dá 24?) | Modelo: `certo`/`talvez`/`impossivel` | É a heurística que guia a busca |
| **Podar** | Código: fica com os B melhores | Controla o custo |

Os pesos `certo=20, talvez=1, impossivel=0.001` são os do artigo. A busca **não é** o modelo: é o seu código chamando o modelo. Isso é o ponto que mais confunde quem lê sobre ToT.

### O avaliador é o teto

`npm run tot -- --oraculo 3 3 8 8` troca o avaliador do modelo por código (força bruta: "esse estado tem solução?"). Com avaliador perfeito, o ToT acha tudo que existe. Sem ele, o ToT **só é tão bom quanto o avaliador**: se o Haiku disser "impossível" para `[3 8 8/3]`, o único caminho certo é podado no nível 1 e não volta mais.

Isso vale para qualquer busca guiada por LLM (inclusive "reflexão", lição 5): **gerar é fácil; avaliar bem é o gargalo.**

---

## 2.4 Custo: o ToT multiplica chamadas

Com B = 3 e até 5 propostas por estado, cada nível faz `≤ 3` chamadas de proposta e `≤ 15` de avaliação. Para 3 níveis: até ~50 chamadas por puzzle, contra 1 do direto.

`npm run comparar` roda 6 puzzles × 5 estratégias. O esperado (e o motivo da lição):

```
haiku direto      acertos 2/6 |   6 chamadas |   9800 tokens | US$ 0.0021
haiku cot         acertos 3/6 |   6 chamadas |  14200 tokens | US$ 0.0049
haiku tot         acertos 5/6 | 214 chamadas | 151000 tokens | US$ 0.0270
opus direto low   acertos 4/6 |   6 chamadas |  21000 tokens | US$ 0.2300
opus direto high  acertos 6/6 |   6 chamadas |  88000 tokens | US$ 1.6000
```

Os números são ilustrativos. Os seus vão variar.

Como ler:

- **O ToT levanta um modelo barato.** Haiku + busca chega perto do Opus, por uma fração do preço, ao custo de muitas chamadas (latência!).
- **Um modelo de raciocínio com `effort` alto faz a busca por dentro.** É o que o thinking nativo aprendeu: testar, voltar, conferir. Uma chamada, sem código de busca.
- Então quando o ToT ainda faz sentido? Quando você tem **um avaliador melhor que o modelo** (código, testes, uma simulação), ou precisa de **controle explícito** da busca (auditar quais caminhos foram descartados e por quê).

---

## Rodando o código

```sh
cd 02-tree-of-thought
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
```

```sh
npm run resolver                       # sem API
npm run direto -- 3 3 8 8
npm run cot -- 3 3 8 8
npm run tot -- 3 3 8 8
npm run tot -- --oraculo 3 3 8 8
npm run comparar
```

```
nível 1: 5 propostas, 5 únicas → mantém 3
   [3 8 8/3]  valor 20  (8 / 3 = 8/3)
   [8 8 1]  valor 1  (3 / 3 = 1)
   [3 8 11]  valor 1  (3 + 8 = 11)
nível 2: 13 propostas, 12 únicas → mantém 3
   [8 1/3]  valor 20  (3 - 8/3 = 1/3)
   ...
nível 3: 9 propostas, 9 únicas → mantém 3
   [24]  valor 20  (8 / 1/3 = 24)

✓ 8 / 3 = 8/3  →  3 - 8/3 = 1/3  →  8 / 1/3 = 24
31 chamadas | 22400 tokens | US$ 0.00390
```

## Experimente

1. Rode `npm run tot -- 3 3 8 8` três vezes. Ele acha sempre? Em que nível o caminho certo é podado quando falha?
2. Troque `B` (breadth) de 3 para 1. Isso vira o quê? (Dica: um CoT com avaliador.) E com B = 6, quanto o custo sobe?
3. Rode com `--oraculo` e sem, nos 6 puzzles. A diferença de acerto é o quanto o avaliador do modelo atrapalha.
4. Troque o avaliador por **3 votos** do Haiku (some os pesos). O acerto sobe? Quanto custa a mais? (Votação: tópico 12.)
5. Mude a busca para DFS com backtracking: explore o melhor filho até o fim e volte só se falhar. Quantas chamadas a menos?
6. Rode `opus direto low` e `opus direto high` só no `2 3 5 12`. Quantos tokens de thinking a mais o `high` gastou para acertar?

## Resumo

- **CoT** = um caminho de raciocínio. Hoje ele está dentro do modelo (thinking nativo, controlado por `effort`).
- **ToT** = busca (BFS/DFS) em que o modelo **propõe** e **avalia**, e o código **aplica, valida, deduplica e poda**.
- **O avaliador é o teto do ToT.** Com avaliador perfeito, acha tudo; com um avaliador ruim, poda o caminho certo.
- **ToT levanta modelo barato, a custo de muitas chamadas.** Modelo de raciocínio com `effort` alto costuma resolver numa chamada só.
- **Use ToT quando tiver um avaliador melhor que o modelo**, ou quando precisar auditar a busca.
