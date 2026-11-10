# Uma rede neural aprendendo a jogar Flappy

**A pergunta:** quando uma rede neural "aprende a jogar", o que ela aprende de verdade? E o que a impede de jogar perfeito?

Tudo foi feito do zero, sem bibliotecas de IA. Assim dá para ver cada peça funcionando. Para rodar: [README.md](README.md).

## Resumo em 7 frases

1. **Uma rede neural é uma fórmula com muitos números ajustáveis.** Treinar é procurar bons números.
2. **Dá para treinar de dois jeitos:** imitando a evolução (sem matemática) ou com cálculo (gradiente). Aqui os dois chegam no mesmo lugar.
3. **Primeiro descubra se o jogo tem solução.** Um "oráculo" provou que todo percurso pode ser vencido. Então, quando a rede morre, a culpa é dela.
4. **Compare com uma regra simples.** Uma regra de duas linhas já acerta 80%. A rede só impressiona se passar disso.
5. **Teste em percursos que a rede nunca viu.** E repita várias vezes: a mesma configuração pode dar 57% ou 97%.
6. **O que a rede vê importa mais que o tamanho dela.** 2 entradas bem escolhidas aprendem 8× mais rápido que 5.
7. **A rede aprende só o que a nota cobra.** Ela ignora a velocidade, porque quase nunca é punida por isso.

---

## 1. O jogo

Um pássaro fica parado na horizontal. Canos vêm da direita, cada um com um buraco (o **vão**) numa altura aleatória.

A cada **frame** (um instante do jogo), o jogador decide só uma coisa: **bater as asas ou não**.

- Bater as asas joga o pássaro para cima.
- A gravidade puxa para baixo.
- Encostar no cano, no chão ou no teto mata.
- Pontos = canos ultrapassados.

**Objetivo:** o programa aprender a jogar sozinho, sem ninguém escrever a regra.

## 2. O que é uma rede neural

É uma **função**: entram números, sai um número.

- **Entram 5 números** que descrevem a situação: altura, velocidade, distância até o cano, onde está o vão atual e o próximo.
- **Sai 1 número.** Se for maior que zero, o pássaro bate as asas.

```
  entradas (5)          meio (6 neurônios)       saída (1)
  altura         ●─┐
  velocidade     ●─┼─▶ ●
  dist. ao cano  ●─┼─▶ ●   ──────────────────▶  ●   > 0 ? bate : espera
  vão atual      ●─┼─▶ ●
  próximo vão    ●─┘   ●
```

Cada linha do desenho é um **peso**: um número que diz quanto aquela entrada importa.

Cada **neurônio** faz três coisas:
1. Multiplica cada entrada pelo seu peso e soma tudo.
2. Soma um ajuste fixo (o **viés**).
3. "Achata" o resultado para ficar entre -1 e +1 (função `tanh`).

Essa rede tem 43 números ajustáveis. Com números aleatórios, joga mal. Com os números certos, joga bem.

**Treinar = encontrar os números certos.** Código: [`src/nn.rs`](src/nn.rs).

## 3. Dois jeitos de treinar

### Jeito 1: evolução ([`src/neuroevolution.rs`](src/neuroevolution.rs))

Imita a seleção natural:

1. Cria 50 redes com números aleatórios (a **população**).
2. Cada uma joga. A nota (**aptidão**) é quanto tempo sobreviveu.
3. As melhores viram "pais". Os "filhos" misturam os números dos pais (**cruzamento**) e ganham pequenas mudanças aleatórias (**mutação**).
4. Repete. Cada rodada é uma **geração**.

Sem cálculo nenhum: só tentativa, erro e seleção.

### Jeito 2: gradiente / REINFORCE ([`src/reinforce.rs`](src/reinforce.rs))

Uma rede só, que vai se ajustando:

1. A rede diz a *chance* de bater as asas, e a ação é sorteada. Assim ela experimenta.
2. Depois de várias partidas, olhamos cada decisão: o que veio depois foi melhor ou pior que o normal?
3. Usamos cálculo (o **gradiente**) para ajustar todos os números de uma vez: decisões boas ficam mais prováveis, ruins menos.

É assim que redes gigantes (como as de IA de texto) são treinadas. A evolução só funciona bem com redes pequenas.

## 4. Como saber se aprendeu de verdade

- **Treino × teste.** A rede treina em alguns percursos. Depois testamos em **30 percursos que ela nunca viu**. Só esse número de teste é honesto: mostra se ela aprendeu a jogar ou só decorou.
- **"Resolvido".** O pássaro sobreviveu até o limite de 10.000 frames (uns 136 canos).
- **Semente.** Todo o "acaso" vem de um número inicial (a semente). Mesma semente = mesmo resultado. Isso permite repetir qualquer experimento.
- **Mediana de várias execuções.** O treino tem muita sorte envolvida. Por isso quase todo resultado aqui é a mediana de 8 a 10 execuções.

---

## 5. Os experimentos

Cada seção é um arquivo em `src/experiments/`. Rode com `cargo run --release -- <nome>`.

### 5.1 Testar as ferramentas primeiro (`sanity`)

Antes de tudo, conferimos se o código está certo:

| Teste | Resultado |
|---|---|
| O cálculo do gradiente bate com uma medição "na força bruta"? | sim (erro de 0,000000006) |
| Mesma semente dá o mesmo jogo? | sim |
| O oráculo diz "tem solução" para um percurso normal e "não tem" para um vão minúsculo? | sim |

**Por que isso importa:** um gradiente errado não trava nada. O treino só fica pior, em silêncio. É o pior tipo de bug.

### 5.2 Quanto é uma nota boa? (`baselines`)

Comparamos com jogadores que não aprendem nada:

| Jogador | canos (média) | resolvidos |
|---|---:|---:|
| nunca bate / sempre bate / ao acaso | 0 | 0% |
| regra óbvia: "bate se estiver abaixo do vão e caindo" | 26,6 | 0% |
| melhor regra escrita à mão (2 comparações) | 121,0 | 80% |
| **oráculo** | — | **30 de 30 têm solução** |

O que isso diz:
- Qualquer cano passado já é aprendizado (o acaso faz zero).
- A rede precisa passar de **80%** para ser melhor que uma regra simples.
- **Todo percurso tem solução.** Se a rede morre, a culpa é dela, não do jogo.

**Como o oráculo funciona:** a física usa números "redondos" (múltiplos de 0,5). Então o pássaro só pode estar em uns 49 mil estados diferentes. O oráculo acompanha *todos* os estados possíveis, frame a frame, e descarta os que batem. Se sobrar algum no final, o percurso tem solução. É uma resposta exata, não um palpite.

### 5.3 Evolução, uma rodada (`ga`)

```
geração  melhor nota  canos do melhor
    0         192          2      ← números aleatórios já passam 2 canos
    7        1919         25
   27        9995        135      ← sobreviveu aos 2 percursos de treino
teste: resolveu 60% dos percursos novos
```

- **É muito rápido:** 0,1 segundo.
- **Ir bem no treino não é ir bem no teste.** Venceu o treino, mas só 60% no teste. O melhor de 50 provavelmente teve sorte (a **maldição do vencedor**).

### 5.4 Mexendo um botão por vez (`ablation`)

Mudamos **uma coisa de cada vez** e medimos o efeito. Cada linha = mediana de 10 execuções.

| Mudança | gerações até resolver | **teste** |
|---|---:|---:|
| **padrão** (6 neurônios, 50 redes, 2 percursos por nota) | 32 | **80%** |
| sem neurônios no meio | 18 | 67% |
| só 2 neurônios | 24 | 87% |
| 32 neurônios | 71 | 73% |
| nota com 1 percurso | 40 | 60% |
| nota com 10 percursos | 37 | 90% |
| mutar todos os pesos | 55 | 90% |
| **pais escolhidos ao acaso (sem seleção)** | 150 | **0%** |
| sem cruzamento | 22 | 63% |

O que aprendemos:
- **Rede maior não ajuda, só demora.** 2 neurônios vão tão bem quanto 32.
- **A seleção é tudo.** Sem escolher os melhores, nada é aprendido.
- **Avaliar em mais percursos ajuda muito** (60% → 90%). Menos chance de premiar quem só teve sorte.
- **Nada passa de ~90%**, mesmo sendo possível chegar a 100%. Motivo provável: quando as melhores redes já batem a nota máxima, elas empatam. A seleção não consegue mais separar a "quase perfeita" da "perfeita".

### 5.5 O que a rede vê importa mais (`inputs`)

Mesma rede, mas com entradas diferentes:

| O que a rede vê | gerações | teste |
|---|---:|---:|
| tudo (5 números) | 39 | 83% |
| **só velocidade + vão (2 números)** | **5** | **90%** |
| tudo menos a velocidade | 25 | 87% |
| nada sobre o vão ("cega") | nunca | 0% |
| números crus, sem ajustar a escala | 16 | 93% |
| tudo + um pouco de ruído (±12 px) | 51 | 57% |
| tudo + mais ruído (±30 px) | nunca | 0% |

- **Menos entradas = aprende muito mais rápido.** Entradas inúteis só atrapalham a busca.
- **Eu achei que números crus falhariam. Errei.** A evolução não depende de cálculo, então não sofre com isso.
- **Ruído destrói tudo.** A rede não tem memória: reage a cada leitura ruim.

### 5.6 Funciona em outros jogos? (`generalize`, `oracle-variants`)

Treinamos com uma física e testamos com outras. Números = % de percursos de teste vencidos.

| treinou em ↓ / testou em → | padrão | vão menor (120) | gravidade forte | gravidade fraca | canos rápidos |
|---|---:|---:|---:|---:|---:|
| padrão | 83% | 0% | **100%** | 3% | 0% |
| canos rápidos | 93% | 0% | 100% | 30% | 0% |
| *oráculo* | *tem solução* | *tem solução* | *tem solução* | *tem solução* | *tem solução* |

- **Todas as versões têm solução.** Os 0% são falha da rede, não do jogo.
- **Gravidade forte funciona melhor que o próprio jogo de treino.** Um pássaro mais pesado para mais rápido, então erra menos.
- **Gravidade fraca e canos rápidos quebram a rede.** Eles exigem antecipar (agir antes do cano chegar). A rede só reage ao agora.

### 5.7 Abrindo a caixa (`inspect`)

Rode `ga` antes (ele salva a melhor rede em `out/champion.json`).

Este mapa mostra quando a rede bate as asas. Linhas = onde está o vão. Colunas = velocidade do pássaro.

```
                          velocidade: subindo ......... caindo
  vão um pouco acima       .  .  .  .  .  .  .  .  .  .  .
  vão acima                +  +  +  +  +  +  +  +  +  +  .
  vão bem acima            #  #  #  #  #  #  #  #  +  +  +
  vão muito acima          #  #  #  #  #  #  #  #  #  #  #
              (# = quase sempre bate, + = às vezes, . = raramente)
```

**A rede aprendeu uma regra só: "bata se o vão estiver uns 60 px acima de mim".** Ela ignora a velocidade (as linhas são iguais da esquerda para a direita).

**Onde ela morre** (300 percursos novos):

| Próximo vão está... | chance de morrer |
|---|---:|
| **muito abaixo (desce 200+ px)** | **2,32%** |
| um pouco abaixo | 0,00% |
| quase na mesma altura | 0,07% |
| um pouco acima | 0,11% |
| muito acima (sobe 200+ px) | 0,96% |

**Eu achei que ela morreria nas subidas. Morre nas descidas.** Caindo rápido, ela começa a frear na mesma altura de sempre e passa do ponto. Como grandes descidas são raras (8%), a nota quase não pune isso. Então a rede nunca aprende a usar a velocidade.

### 5.8 O segundo jeito: REINFORCE (`reinforce`)

Mesma rede, agora treinada com gradiente.

Termos novos:
- **Taxa de aprendizado:** o tamanho de cada ajuste. Pequena demais não sai do lugar; grande demais fica instável.
- **Repetição de ação:** a rede decide a cada 3 frames, não a cada frame.
- **Desconto (γ):** quanto o futuro conta. Com 0,97, cada decisão "responde" pelas ~30 seguintes.

```
ajuste   teste
  300      0%     ← aqui a evolução já tinha resolvido
  400     83%
 1000     63%     ← piorou!
 2000     93%     (17 segundos)
```

- **Não melhora sempre.** Sobe e desce. Por isso, só medianas são confiáveis.
- **Decidir a cada frame** termina melhor (87–90%), mas demora 2× mais.
- **A taxa de aprendizado é o botão mais sensível.** Muito pequena (0,001) não aprende nada.
- **Não guarda o melhor resultado.** Pode piorar depois de chegar a 80%. A evolução guarda os melhores de graça.

**Evolução × REINFORCE:**

| | Evolução | REINFORCE |
|---|---|---|
| Tempo até ~80% | 0,1 s | ~1 s |
| Guarda a melhor rede | sim | não |
| Teto alcançado | 80–90% | 63–93% |
| Funciona com redes gigantes | não | sim |

**Os dois param em 80–90%, assim como a regra escrita à mão.** Quando métodos tão diferentes param no mesmo ponto, o problema está no que eles têm em comum: a rede só reage ao agora, vê sempre as mesmas entradas e recebe a mesma nota.

---

## 6. Lições para levar

- **Confira o gradiente** antes de treinar. Bugs ali não aparecem, só pioram tudo.
- **Tenha um piso e um teto.** Uma regra simples e um "oráculo". Sem eles, um número sozinho não diz nada.
- **Desconfie do melhor de muitos.** Ele provavelmente teve sorte.
- **A rede otimiza a nota, não a sua intenção.** Se a nota não pune um erro, a rede não corrige.
- **Escolher bem as entradas vale mais que aumentar a rede.**
- **Gradiente funciona em grande escala; evolução não.** Mas, para redes pequenas, a evolução é simples e difícil de bater.

### Surpresas (eu previ o contrário)

1. Números crus funcionaram *melhor* (§5.5).
2. As mortes vêm das descidas, não das subidas (§5.7).
3. A rede ignora a velocidade (§5.7).
4. Gravidade forte funciona *melhor* que o jogo de treino (§5.6).
5. A regra "óbvia" escrita à mão vence 0% (§5.2).

## 7. Próximos passos

1. **Uma nota que não empata no topo** (mais percursos, ou deixar o jogo mais difícil aos poucos). Será que chega a 100%?
2. **Dar memória à rede** (mostrar os últimos frames). Assim ela poderia antecipar.
3. **Trocar o REINFORCE por um método mais moderno** (PPO).
4. **NEAT:** deixar a evolução escolher também o tamanho da rede.
5. **Rodar a população em paralelo** para ficar mais rápido.

## Para quem quer a matemática

**Retropropagação** (`backward` em `nn.rs`): calcula a "culpa" de cada peso no erro, de trás para frente.
```
culpa do peso      = culpa do neurônio de destino × entrada que o peso multiplica
culpa da camada anterior = mesma conta, voltando pelos mesmos pesos
```

**REINFORCE** (`reinforce.rs`): com `p` = chance de bater e `a` = 1 se bateu, 0 se não:
```
ajuste = (a − p) × (quão melhor que o normal foi o resultado)
```
Se bateu e deu certo, aumenta a chance de bater. Se deu errado, diminui.

## Glossário

| Termo | Em uma frase |
|---|---|
| **Aptidão / nota** | Quão bem uma rede jogou. Aqui, quanto tempo sobreviveu. |
| **Cruzamento** | Criar um filho misturando os números de dois pais. |
| **Entradas** | Os números que a rede recebe para decidir. |
| **Frame** | Um instante do jogo. |
| **Geração** | Uma rodada da evolução. |
| **Gradiente** | Para cada peso: para que lado mexer para melhorar. |
| **Mediana** | O valor do meio, depois de ordenar. Menos sensível a sorte que a média. |
| **Mutação** | Pequena mudança aleatória nos números de um filho. |
| **Neurônio** | Soma as entradas com pesos e achata o resultado. |
| **Oráculo** | Programa que testa todas as jogadas possíveis e diz se dá para vencer. |
| **Peso** | Número que diz quanto uma entrada importa. |
| **Política** | A estratégia do jogador: o que fazer em cada situação. |
| **REINFORCE** | O método mais simples de treinar com gradiente por tentativa e erro. |
| **Retropropagação** | Jeito de calcular o gradiente de todos os pesos de uma vez. |
| **Semente** | Número inicial do sorteio. Mesma semente = mesmo resultado. |
| **Taxa de aprendizado** | Tamanho de cada ajuste nos pesos. |
| **Teste** | Percursos que a rede nunca viu no treino. |
| **Viés** | Ajuste fixo somado em cada neurônio. |

## Referências

- Williams (1992): REINFORCE.
- Kingma & Ba (2014): Adam.
- Such et al. (2017): *Deep Neuroevolution*.
- Stanley & Miikkulainen (2002): NEAT.
- Sutton & Barto, *Reinforcement Learning: An Introduction*, cap. 13.
