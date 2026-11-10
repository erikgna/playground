# 1. Como um LLM funciona

Código do tópico: [`01-llm-basics/llm.ts`](01-llm-basics/llm.ts)

## A ideia em uma frase

Um LLM (como o Claude ou o ChatGPT) é um **autocompletar muito bom**. Ele lê o texto e adivinha o próximo pedaço. Depois adiciona esse pedaço ao texto e adivinha o próximo. E assim por diante, até terminar.

```
"O céu está" → adivinha "azul" → "O céu está azul" → adivinha "." → ...
```

Tudo neste tópico é sobre esse ciclo: **o que ele lê** (tokens), **quanto ele consegue ler** (janela de contexto) e **como ele escolhe** (sampling).

---

## 1.1 Tokens: os "pedaços" de texto

O modelo não lê letras nem palavras inteiras. Ele lê **tokens**, que são pedaços de palavras.

- Palavras comuns em inglês costumam ser 1 token: `the`, `house`.
- Palavras raras ou em português se quebram em vários: `paralelepípedo` → `paral` + `elep` + `íp` + `edo`.
- Em média, 1 token ≈ 4 letras em inglês. **Português gasta mais tokens** para dizer a mesma coisa.

Curiosidade: como o modelo vê pedaços e não letras, ele erra coisas que parecem fáceis, como contar letras de uma palavra.

### Por que isso importa: você paga por token

| | Preço (Claude Opus 5.5) |
|---|---|
| Tokens que você **envia** (entrada) | US$ 4 por 1 milhão |
| Tokens que ele **responde** (saída) | US$ 20 por 1 milhão |

Três coisas que surpreendem:

1. **Responder custa 5× mais que ler.** Respostas longas são caras.
2. **O "pensamento" do modelo também é cobrado**, mesmo quando você não vê.
3. **O modelo não tem memória.** A cada mensagem, o seu programa reenvia a conversa inteira. Uma conversa longa fica cada vez mais cara.

> Analogia: é como ligar para alguém com amnésia. A cada ligação você precisa contar a história toda de novo, desde o início.

---

## 1.2 Janela de contexto: quanto ele consegue ler

A **janela de contexto** é o máximo de texto que o modelo lê de uma vez: instruções + conversa + resposta. Passou do limite, dá erro.

Os modelos atuais aceitam cerca de **1 milhão de tokens** (alguns livros inteiros).

Mas atenção: **caber não é o mesmo que ser bem lido.**

- Quanto mais texto, mais o modelo se perde.
- Ele presta mais atenção no **começo e no fim** do que no meio.
- Mais texto = mais caro e mais lento.

> Analogia: é como estudar para uma prova. Ler 10 páginas certas é melhor que ler 500 páginas onde a resposta está escondida no meio.

**Dica prática:** mande só o que importa. Em textos longos, coloque o material primeiro e a pergunta no final.

---

## 1.3 Sampling: por que a resposta muda toda vez

Para cada próximo pedaço, o modelo dá uma **nota** para cada opção possível. Exemplo para "O céu está ___":

```
azul     ████████████  62%
nublado  ████          18%
limpo    ███           12%
...
pizza                  0,01%
```

Depois ele **sorteia**, com as opções mais prováveis tendo mais chance. Por isso a mesma pergunta pode dar respostas diferentes.

Dois "botões" controlam esse sorteio:

- **Temperature:** baixa = quase sempre escolhe o favorito (previsível). Alta = escolhe opções menos óbvias (criativo, mas erra mais).
- **Top-p:** corta as opções absurdas (como "pizza") antes de sortear.

Nos modelos Claude atuais **você não mexe mais nesses botões**: o próprio modelo cuida disso. A lição que fica é:

> **A resposta de um LLM nunca é 100% previsível.** Projete seu sistema contando com isso.

- Precisa de formato fixo? Use structured output (tópico 2).
- Quer saber se algo melhorou? Teste várias vezes, não uma só.

---

## Rodando o código

```sh
cd 01-llm-basics
npm install
npm run sampling                                 # simula o sorteio, sem precisar de API
export ANTHROPIC_API_KEY=sk-ant-...
npm run tokens -- "Olá, mundo! Hello, world!"    # conta tokens (grátis)
npm run chat -- "explique recursão em 3 frases"  # resposta ao vivo + custo
```

O `chat` mostra no final algo como:

```
[in 20 | out 85 | 1º token 900ms | total 2100ms | US$ 0.00178 | stop=end_turn]
```

- `in` / `out`: tokens enviados e recebidos.
- `1º token`: quanto tempo até a primeira palavra aparecer (é o que dá a sensação de "rápido" ou "lento").
- `stop`: por que parou. `end_turn` = terminou normal; `max_tokens` = foi cortado.

## Experimente

1. Conte os tokens de uma frase em português e da mesma frase em inglês. Qual gasta mais?
2. Rode `npm run sampling` várias vezes e veja o sorteio mudar.
3. Faça a mesma pergunta 3 vezes no `chat`. As respostas são iguais?

## Resumo

- **Token** = pedaço de palavra. É a unidade de preço e de limite.
- **Janela de contexto** = quanto cabe. Mas menos texto, bem escolhido, funciona melhor.
- **Sampling** = o modelo sorteia a próxima palavra. Por isso as respostas variam.
- **O modelo não lembra de nada**: quem lembra é o seu código, reenviando a conversa.
