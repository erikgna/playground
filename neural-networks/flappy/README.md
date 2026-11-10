# POC: uma rede neural aprendendo um jogo estilo Flappy

A pergunta: **o que uma rede neural realmente aprende quando "aprende a jogar" um jogo, e o que a limita?**

Tudo foi escrito do zero: a rede (passe para a frente + retropropagação), o jogo e dois métodos de treino diferentes. Nenhuma biblioteca de machine learning é usada, então nada fica escondido.

> **Nunca mexeu com isso?** Comece pela seção [0. Para quem está começando](#0-para-quem-está-começando). Ela explica, sem pré-requisitos, cada ideia usada no resto do documento. O [glossário](#glossário) no final resume cada termo em uma linha.

## Como rodar

```
npm install           # instala as dependências (só uma vez)

npm run viz           #     empacota o visualizador; depois abra web/index.html no navegador
npm run sanity        # 00  minhas ferramentas estão certas? (gradiente, determinismo, oráculo)
npm run baselines     # 01  qual pontuação não significa nada / é fácil / é o teto
npm run ga            # 02  uma execução de neuroevolução, com cada geração impressa
npm run ablation      # 03  um botão de cada vez, 10 execuções cada        (~2,5 min)
npm run inputs        # 04  o que a rede enxerga importa mais que o tamanho dela
npm run generalize    # 05  treinar com uma física, testar com outras
npm run oracle-variants # 05b essas outras físicas sequer têm solução?
npm run reinforce     # 06  abordagem nº 2: gradiente de política (REINFORCE) na mesma rede
npm run inspect       # 07  abrir a caixa: pesos, superfície de decisão, onde ela morre
```

**Existe também um port em Rust** em [`rust/`](rust/README.md): os mesmos experimentos, sem dependências, com a mesma saída do TS número por número (salvo uma exceção documentada) e 1,5–3,9× mais rápido. `cd rust && cargo run --release -- ga`.

Todo experimento aceita ajustes no formato `--chave=valor` (ex.: `npm run ga -- --hidden=2 --seed=7`). O `--` sozinho é necessário: ele diz ao npm que o resto vai para o script.

**O jeito mais rápido de ver algo:** `npm run viz` e abra `web/index.html` no navegador. Não precisa de servidor: é um arquivo HTML comum. Veja [O visualizador](#o-visualizador) logo abaixo.

Os experimentos (`npm run sanity`, `ga`, etc.) rodam no terminal e imprimem tabelas. A saída deles está em inglês; as colunas são explicadas nas seções abaixo e nos comentários de cada arquivo em `src/experiments/`.

### Onde os resultados ficam salvos

| O quê | Onde | Observação |
|---|---|---|
| Tudo o que cada experimento imprime | `results/<experimento>_<data-hora>.txt` | Um arquivo por execução, com os argumentos usados no cabeçalho. Desligue com `--save=0`. Esta pasta **não** é ignorada pelo git, então dá para versionar. |
| A rede campeã do `npm run ga` | `out/champion.json` | Sobrescrito a cada execução; é o que `npm run inspect` lê. `out/` é ignorada pelo git. |
| A sessão do visualizador | o `localStorage` do navegador | Salva sozinha a cada ~2 s. Ao reabrir a página, continua de onde parou. Só existe naquele navegador. |
| O campeão do visualizador | o arquivo `.json` que você exportar | Mesmo formato de `out/champion.json`. |

### O visualizador

Você vê 50 pássaros jogando o mesmo percurso ao mesmo tempo, cada um controlado por uma rede diferente. Quando todos morrem, o algoritmo genético cria a próxima geração. São três colunas:

1. **Jogo e tempo.** Pausar (<kbd>espaço</kbd>), avançar 1 frame (<kbd>.</kbd>), pular a geração inteira (<kbd>n</kbd>), velocidade de 1× a 300×, e **turbo** (o mais rápido que o navegador aguenta, centenas de gerações por minuto). "Assistir o campeão" põe só a melhor rede para jogar percursos novos, um atrás do outro, e conta quantos ela termina.
2. **O que está acontecendo.**
   - Estatísticas da geração e do campeão.
   - **Gráfico de progresso:** o recorde da geração, a média da população e a % de percursos de validação que o melhor termina.
   - **Superfície de decisão:** o mapa de quando a rede bate as asas, igual ao da §8, mas ao vivo.
   - **Desenho da rede em foco.**
3. **Configurações e salvamento.**
   - Os botões do algoritmo genético (mutação, elite, torneio, cruzamento, percursos por avaliação, aptidão) valem na próxima geração, sem recomeçar.
   - Rede (população, neurônios, entradas) e física (vão, gravidade, velocidade dos canos) exigem recomeçar.
   - Exportar/importar o campeão. Dá para importar o `out/champion.json` do terminal.

**Recorde ≠ qualidade.** O "recorde" é o máximo de canos em *um* percurso, e um único percurso pode ser fácil ou difícil por sorte. Por isso o visualizador escolhe o **campeão** de outro jeito. A cada geração, o melhor indivíduo joga 30 percursos de **validação** (`VALIDATION_SEEDS` em `src/sim.ts`, nunca usados no treino). Se terminar mais deles que o campeão atual, ele vira o novo campeão e é medido nos 30 percursos de **teste**. O número de teste é o que diz quão bem a rede joga. Validação e teste são conjuntos separados porque, se o teste servisse para escolher, ele deixaria de ser uma medida honesta (§4, maldição do vencedor).

**Quanto tempo leva:** na velocidade 1×, uma geração boa pode durar até 10.000 frames ≈ 2,8 minutos. Com o turbo ligado, o recorde costuma chegar a 135 canos (o limite) entre a geração 20 e a 80, e o campeão a 80–100% no teste em menos de 1 minuto.

---

## 0. Para quem está começando

### O jogo

Um pássaro fica parado na horizontal enquanto canos vêm da direita. Cada cano tem uma abertura (o **vão**) em uma altura aleatória. A cada **frame** (um "instante" do jogo, como um quadro de um filme) o jogador decide uma única coisa: **bater as asas ou não**. Bater as asas joga o pássaro para cima; a gravidade puxa para baixo. Encostar em cano, chão ou teto mata. A pontuação é o número de canos ultrapassados.

O objetivo do projeto é fazer um programa **aprender sozinho** a jogar, sem que ninguém escreva a regra "bata as asas quando…".

### O que é uma rede neural

Uma rede neural é uma **função**: recebe números e devolve números. Aqui ela recebe 5 números que descrevem a situação (altura do pássaro, velocidade, distância até o próximo cano, quanto o vão está acima ou abaixo…) e devolve 1 número. Se esse número for maior que zero, o pássaro bate as asas.

O que torna a rede interessante é que o comportamento dela depende de dezenas de números ajustáveis chamados **pesos**. Com pesos aleatórios, ela joga mal. Com os pesos "certos", ela joga bem. **Treinar = procurar bons pesos.**

```
  entradas (5)        camada oculta (6)        saída (1)
  ────────────        ─────────────────        ─────────
  y   (altura)    ●─┐
  vy  (velocid.)  ●─┼─▶ ●  cada neurônio:  ─┐
  dx  (dist. cano)●─┼─▶ ●  1. soma ponderada ├─▶ ●  > 0 ? bate as asas : espera
  dy1 (vão 1)     ●─┼─▶ ●     das entradas  ─┘
  dy2 (vão 2)     ●─┘   ●  2. passa por tanh
                        ●     (achata para -1..+1)
                        ●
```

Cada linha do desenho é um peso. Um **neurônio** multiplica cada entrada pelo seu peso, soma tudo com um **viés** (um ajuste fixo) e passa o resultado por uma **função de ativação** (aqui, `tanh`, que achata qualquer número para o intervalo -1 a +1). Essa rede "5-6-1" tem 43 pesos e vieses no total. O arquivo [`src/nn.ts`](src/nn.ts) explica isso em detalhes, linha por linha.

### Duas formas de encontrar bons pesos

**1. Neuroevolução (algoritmo genético), em [`src/neuroevolution.ts`](src/neuroevolution.ts):** imita a seleção natural.
1. Cria 50 redes com pesos aleatórios (a **população**).
2. Cada uma joga. A nota dela (a **aptidão**, ou *fitness*) é quanto tempo sobreviveu.
3. As melhores viram "pais". Os "filhos" são cópias deles, misturadas (**cruzamento**) e levemente alteradas ao acaso (**mutação**).
4. Repete. Cada rodada é uma **geração**.

Não há matemática sofisticada: é tentativa, erro e seleção.

**2. Gradiente de política (REINFORCE), em [`src/reinforce.ts`](src/reinforce.ts):** uma única rede que se ajusta aos poucos.
1. A rede dá uma *probabilidade* de bater as asas, e a ação é sorteada com essa probabilidade (assim ela às vezes experimenta).
2. Depois de várias partidas, olhamos cada decisão: o que veio depois foi melhor ou pior que o normal?
3. Usando cálculo (o **gradiente**, calculado pela **retropropagação**), ajustamos *todos* os pesos ao mesmo tempo para tornar as decisões boas mais prováveis e as ruins menos prováveis.

Esse segundo método é o mesmo princípio usado para treinar redes gigantes. O primeiro só funciona bem com redes pequenas como esta.

### Como saber se aprendeu de verdade

- **Treino × teste.** A rede treina em alguns percursos (sequências de canos). Para saber se ela aprendeu a *jogar*, e não só *decorou* aqueles percursos, medimos o desempenho em **30 percursos de teste que o treino nunca usa** (`TEST_SEEDS` em [`src/sim.ts`](src/sim.ts)). Todo número de "teste" neste documento vem deles.
- **Semente (seed).** Todo o "acaso" do projeto vem de um gerador com semente ([`src/rng.ts`](src/rng.ts)). Mesma semente = mesmo resultado, sempre. Isso permite repetir e investigar qualquer experimento.
- **"Resolvido" (solved).** Uma partida é "resolvida" se o pássaro sobrevive até o limite de 10.000 frames (≈136 canos). "Teste: 80% resolvido" = sobreviveu até o fim em 24 dos 30 percursos de teste.
- **Referências (baselines).** Para saber se uma pontuação é boa, comparamos com políticas que não aprendem nada: bater as asas ao acaso, uma regra de duas linhas escrita à mão… e o **oráculo**, um programa que testa *todas* as sequências possíveis e diz se o percurso tem solução.
- **Medianas de várias execuções.** O treino tem muito acaso. Uma execução isolada pode dar 57% ou 97% com as mesmas configurações. Por isso, quase todo resultado aqui é a mediana de 8 a 10 execuções.

### Como ler o resto do documento

Cada seção a seguir corresponde a um experimento (um arquivo em `src/experiments/`). Em cada uma há uma tabela de resultados e, logo depois, o que ela quer dizer. Frases como "eu previ X e estava errado" são registros honestos de hipóteses que falharam, e quase sempre são a parte mais instrutiva.

---

## 1. As peças

```
              ┌──────────── features.ts ────────────┐
 game.ts      │ y, vy, dx, dy até o próximo vão,    │      nn.ts                 sim.ts
 (um frame    │ dy até o seguinte — normalizados    │      MLP 5-6-1            bate as asas
  por step)──▶│ para ~±1                            │──▶   oculta tanh  ──▶ sse logit > 0
              └─────────────────────────────────────┘      saída linear
                                                                │
                      ┌─────────────────────────────────────────┴──────────────┐
                      ▼                                                        ▼
          neuroevolution.ts (sem gradientes)                     reinforce.ts (com gradientes)
          população de vetores de pesos                          um único vetor de pesos
          aptidão = frames sobrevividos (+ moldagem)             sorteia bater ~ Bernoulli(p)
          seleção → cruzamento → mutação                         ∇ log π(a|s) · vantagem → Adam
```

("sse" = "se e somente se". "Bernoulli(p)" = sorteio de sim/não com probabilidade p.)

| Arquivo | O que é | Por que foi feito assim |
|---|---|---|
| `rng.ts` | mulberry32 + Box-Muller (gerador aleatório com semente + conversão para curva normal) | `Math.random()` não aceita semente. Todo resultado aqui pode ser reproduzido. |
| `game.ts` | Física sem tela. `step(flap)` avança um frame. | Sem relógio, então milhões de frames por segundo. Os canos dependem só da semente, nunca do pássaro. |
| `features.ts` | Observadores: o que a rede enxerga | Intercambiáveis, para o experimento 04 poder testá-los. |
| `nn.ts` | MLP (rede de camadas) sobre um `Float64Array` **achatado** | O algoritmo genético precisa de um genoma para mutar; a retropropagação precisa de um gradiente com o mesmo layout. Um único array achatado serve aos dois. |
| `sim.ts` | `runEpisode`, `evaluate`, `TEST_SEEDS` | Toda política (rede, regra, cara ou coroa) passa pela mesma avaliação. **30 percursos reservados que o treino nunca vê.** |
| `oracle.ts` | "Este percurso tem solução?", de forma exata | Ver §3. Separa "a política é ruim" de "o percurso é impossível". |
| `policies.ts` | Políticas que não aprendem (nunca bater, ao acaso, regra à mão) | As réguas para comparar os resultados aprendidos. |
| `neuroevolution.ts` | Algoritmo genético: elitismo, torneio, cruzamento uniforme, mutação gaussiana | `nextGeneration()` é separado para o visualizador poder avançá-lo enquanto desenha. |
| `reinforce.ts` | REINFORCE com retornos normalizados por lote, Adam, repetição de ação | O mesmo `MLP` do algoritmo genético, treinado com `backward()`. |
| `viz.ts` + `web/` | Visualizador no navegador: controles, gráficos, salvamento | Usa os mesmos módulos. Só desenha, sem física própria. |
| `cli.ts` | Leitor de `--chave=valor` + `saveOutput()` | Ajustar experimentos sem editar código, e salvar a saída de cada execução em `results/`. |
| `experiments/` | Um arquivo por experimento (00–07) + `harness.ts` (várias execuções → medianas) | Cada seção deste README corresponde a um deles. |

### As duas contas que vale a pena saber de cor

**Retropropagação** (`nn.ts › backward`), por camada, andando para trás, com `delta = dL/dz` (o quanto o erro L muda se a soma z daquele neurônio mudar):
```
dL/dW[o][i] = delta[o] · a_prev[i]
dL/db[o]    = delta[o]
delta_prev[i] = Σ_o W[o][i] · delta[o] · act'(a_prev[i])        tanh' = 1 - a²   (calculada pela saída, sem precisar guardar z)
```
Em palavras: a "culpa" de cada peso é a culpa do neurônio onde ele chega vezes a entrada que ele multiplica. E a culpa passa para a camada anterior pelos mesmos pesos, no sentido inverso.

**Gradiente de política para uma ação binária** (`reinforce.ts`). Com p = sigmoid(z):
```
d log π(a) / dz = a − p          a ∈ {0, 1}
```
Esse número vezes a vantagem é toda a "função de perda". Todo o resto é `backward()`. Em palavras: se o pássaro bateu as asas (a=1) e isso deu certo, empurre p para cima na proporção de (1 − p); se deu errado, empurre para baixo.

---

## 2. Checagens de sanidade primeiro (`npm run sanity`)

Antes de qualquer experimento, testamos as ferramentas. Se elas estiverem erradas, todo o resto também estará.

| Checagem | Resultado |
|---|---|
| Retropropagação vs diferenças finitas centrais (tanh, relu; 79 parâmetros) | pior erro relativo 6,5e-9 / 2,4e-12 |
| Mesma semente → mesmos canos; mesma semente → execução idêntica do algoritmo genético | passou |
| `predict()` (caminho rápido, sem alocações) == `forward()` | diferença máxima 0 |
| Oráculo: semente padrão tem solução; um vão de 20 px não tem | passou |

**Diferenças finitas** = medir a derivada "na força bruta": mexer um peso um tiquinho para cima e para baixo e ver quanto a saída mudou. Se bater com o que a retropropagação calculou, a retropropagação está certa.

Por que se dar ao trabalho: um gradiente errado não quebra nada. O REINFORCE ainda "meio que aprenderia", e esse é o pior tipo de bug, porque não aparece.

**A primeira versão desta checagem falhou, e a falha estava no meu teste.** Eu afirmei que "uma regra escrita à mão sobrevive à semente 1". Ela morreu no cano 36. O jogo estava certo. A regra (`bater as asas se estiver abaixo do vão e caindo`) só consegue subir uns 4 px/frame, e um vão que pula de baixo para cima exige uns 7 px/frame. Isso levou à criação do oráculo.

---

## 3. Referências e o teto verdadeiro (`npm run baselines`)

30 percursos reservados. Cada partida é limitada a 10.000 frames (≈136 canos). "Resolvido" significa que chegou ao limite.

| Política | média de canos | resolvidos |
|---|---:|---:|
| nunca bater / sempre bater / ao acaso p=0,5 / p=0,1 | 0,0 | 0% |
| regra v1: `y > vão+10 && vy >= 0` | 26,6 | 0% |
| regra: `y > vão && vy >= -4` | 104,5 | 53% |
| regra: `y > vão+20 && vy >= -4` | 120,1 | 77% |
| regra: `y > vão+20 && vy >= -6` | 121,0 | 80% |
| **oráculo** | — | **30/30 têm solução** |

(Lembrete: `y` cresce para baixo, então `y > vão` = "estou abaixo do vão". `vy >= -4` = "não estou subindo mais rápido que 4 px/frame".)

Leitura: jogar ao acaso não faz nada, então qualquer cano passado já é aprendizado. Uma regra de duas comparações chega a 80%. Ou seja, a rede precisa passar de 80% para ser mais esperta que uma regra trivial.

**O oráculo (`oracle.ts`)** é a parte de "construir uma versão pequena da coisa". A gravidade é 0,5 e bater as asas define vy = −8, então toda velocidade é múltipla de 0,5, e toda altura y também. O estado do pássaro `(y, vy)` é, portanto, **discreto** (só existe um número finito de estados, uns 49 mil), e os canos não dependem do pássaro. Assim dá para acompanhar o *conjunto de todos os estados alcançáveis* frame a frame e descartar os que batem. Se o conjunto esvaziar, nenhuma sequência de batidas sobrevive. A resposta é exata, não uma amostra.

O primeiro oráculo usava um `Map` e chamava `collides()` para cada estado: 2,3 ms/frame, uns 12 minutos para 30 sementes. Duas observações o deixaram ~10× mais rápido. A colisão em um frame depende só de y, então dá para calcular o intervalo permitido `[lo, hi]` uma vez por frame. E os estados podem ficar em um mapa de bits achatado em vez de uma tabela hash. Ficou em ~1,7 s por percurso, com pico de 41 mil estados alcançáveis.

**Isso muda como todos os números seguintes devem ser lidos:** toda morte nesses percursos é culpa da política.

---

## 4. Neuroevolução, uma execução (`npm run ga`)

```
gen   best fit   mean fit   best pipes   frames simulated
  0        192        -46          2.0         0.01M      ← pesos aleatórios já passam 2 canos
  7       1919         66         25.0         0.06M
 23       7826        271        105.5         0.36M
 27       9995        433        135.0*        0.53M      ← "resolveu" os dois percursos de treino
first solved at gen 27, 0.7M frames, 0.2s (3.4M frames/s)
champion on held-out test: mean 99.9  median 135  min 2  solved 60%
```

Colunas: `gen` = geração; `best fit` / `mean fit` = aptidão do melhor / média da população (≈ frames sobrevividos); `best pipes` = canos passados pelo melhor; `frames simulated` = custo acumulado; `*` = o melhor sobreviveu até o limite em todos os percursos de treino. A última linha é o campeão nos 30 percursos de teste.

Duas lições, que se repetem mais adiante:

1. **É extremamente barato.** Levou 0,2 s. Uma rede de 43 pesos e uma aptidão que não custa nada calcular são o caso ideal para um algoritmo genético.
2. **"Resolvido no treino" ≠ resolvido.** O campeão sobreviveu aos dois percursos de treino e a só 60% dos de teste. Ele é o melhor de 50 redes em 2 amostras ruidosas: a **maldição do vencedor** (quem ganha uma competição com muito acaso provavelmente teve sorte). Só o número de teste é honesto.

---

## 5. Ablação (`npm run ablation`, 10 execuções por linha, medianas)

**Ablação** = mudar um único "botão" de cada vez em relação ao padrão e medir o efeito. Como só uma coisa mudou, a diferença vem dela.

Colunas: `execuções resolvidas` = quantas das 10 resolveram o treino; `ger. med.` = geração mediana da primeira solução; `frames med.` = custo mediano; **`teste resolvido`** = % de percursos de teste sobrevividos (a coluna que importa); `média teste` = canos médios no teste (máx. ≈136).

| Variante | execuções resolvidas | ger. med. | frames med. | **teste resolvido** | média teste |
|---|---:|---:|---:|---:|---:|
| **padrão** (5-6-1, pop. 50, 2 percursos/avaliação) | 10/10 | 32 | 0,83M | **80%** | 122,0 |
| sem camada oculta (5-1) | 10/10 | 18 | 0,90M | 67% | 112,8 |
| 5-2-1 | 10/10 | 24 | 0,64M | 87% | 126,5 |
| 5-16-1 | 10/10 | 50 | 1,32M | 73% | 115,4 |
| 5-32-1 | 10/10 | 71 | 1,76M | 73% | 114,6 |
| 5-16-16-1 | 10/10 | 91 | 1,92M | 83% | 120,7 |
| 1 percurso / avaliação | 10/10 | 40 | 0,45M | 60% | 102,6 |
| 5 percursos / avaliação | 10/10 | 29 | 2,04M | 87% | 126,5 |
| 10 percursos / avaliação | 10/10 | 37 | 10,44M | 90% | 127,7 |
| pop. 10 | 9/10 | 69 | 0,68M | 83% | 121,2 |
| pop. 200 | 10/10 | 36 | 2,10M | 77% | 112,1 |
| desvio da mutação 0,05 | 10/10 | 20 | 0,62M | 77% | 116,2 |
| desvio da mutação 2,0 | 10/10 | 33 | 0,96M | 87% | 126,4 |
| mutar todos os pesos | 10/10 | 55 | 0,98M | 90% | 128,3 |
| sem elitismo | 10/10 | 63 | 1,69M | 77% | 119,5 |
| **torneio 1 (= sem seleção)** | 2/10 | 150 | 1,20M | **0%** | 2,5 |
| torneio 10 | 10/10 | 16 | 0,61M | 80% | 120,7 |
| sem cruzamento | 10/10 | 22 | 0,65M | 63% | 105,4 |
| aptidão = só frames (sem moldagem) | 10/10 | 47 | 0,89M | 83% | 122,3 |
| percursos fixos (nunca mudam) | 10/10 | 43 | 0,99M | 83% | 123,6 |

("5-6-1" = 5 entradas, 6 neurônios ocultos, 1 saída. "5-16-16-1" = duas camadas ocultas de 16.)

O que a tabela diz:

- **O tamanho da rede quase não importa, e maior é mais lento.** Dois neurônios ocultos vão tão bem quanto 32. Mais pesos significam um espaço maior para a mutação aleatória explorar, então leva mais gerações para encontrar a mesma regra simples. A §8 mostra que regra é essa.
- **A seleção é o algoritmo inteiro.** Com torneio de tamanho 1 (pais escolhidos ao acaso) vira um passeio aleatório: 0%. Mutação sem seleção é só ruído.
- **O ruído da avaliação é a principal alavanca para a generalização.** 1 → 2 → 5 → 10 percursos por avaliação dá 60 → 80 → 87 → 90% no teste, a 12× o custo. Avaliar cada rede em mais percursos reduz a chance de premiar uma rede só porque ela teve sorte.
- **Moldar a aptidão acelera o início da busca** (32 vs 47 gerações), porque desempata os pássaros que morrem todos no cano 1 (o que morreu mais perto do vão fica na frente). Não muda onde a execução termina.
- **Nada passa de uns 90%, embora o oráculo mostre que 100% é possível.** Treinar além da primeira "solução" (5 percursos, 150 gerações, sem parada antecipada; feito em uma execução de rascunho) deu 80–100% por execução com 112M frames: melhor, mas ruidoso e caro. Hipótese: **saturação da aptidão**. Quando os campeões chegam ao limite de frames, eles empatam, e a seleção não consegue distinguir uma rede 99% confiável de uma 99,9% confiável. Só que, a longo prazo, essas pequenas diferenças decidem tudo: 0,99^136 ≈ 25% vs 0,999^136 ≈ 87% de chance de passar os 136 canos.

---

## 6. As entradas importam mais que a rede (`npm run inputs`, 8 execuções)

Mesma rede, mesmo algoritmo, mas o pássaro "enxerga" coisas diferentes (ver `src/features.ts`).

| Entradas | ger. med. | teste resolvido |
|---|---:|---:|
| completas (y, vy, dx, dy1, dy2) | 39 | 83% |
| **mínimas (vy, dy1)** | **5** | **90%** |
| sem velocidade | 25 | 87% |
| cega (sem informação do vão) | nunca | 0% |
| pixels crus (sem normalizar, valores até ~600) | 16 | 93% |
| completas + ruído σ=0,02 (≈12 px) | 51 | 57% |
| completas + ruído σ=0,05 (≈30 px) | nunca | 0% |

(**Normalizar** = dividir os valores para que fiquem perto de -1..+1. **σ** = desvio padrão, o tamanho típico do ruído.)

- **Duas entradas resolvem em 5 gerações; cinco precisam de 39.** Entradas extras sem sinal útil ainda deixam o espaço de busca maior.
- **Eu previ que pixels crus falhariam, e estava errado.** Meu raciocínio era que `tanh(600·w)` satura (fica travada em ±1). E satura mesmo, mas uma tanh saturada é uma função degrau, e uma função degrau de `dy` *é* uma boa regra de bater as asas ("se o vão está acima, bate"). O algoritmo genético não usa gradientes, então uma paisagem plana não o atrapalha. Com descida de gradiente, a saturação atrapalharia (gradiente zero = nada para seguir). A normalização serve ao otimizador, não ao problema.
- **Tirar a velocidade quase não faz falta.** A §8 explica por quê: as redes treinadas a ignoram de qualquer jeito.
- **Ruído de sensor destrói tudo rapidamente.** ±30 px é um quinto do vão, e a política reage à leitura de cada frame. Nada em uma rede *feedforward* (sem memória, que só olha o frame atual) consegue fazer uma média ao longo do tempo.

---

## 7. Generalização (`npm run generalize`, `npm run oracle-variants`)

**Generalizar** = funcionar em situações que não apareceram no treino. Aqui, treinamos com uma física e testamos com outras (vão menor, gravidade diferente, canos mais rápidos ou mais próximos).

As células mostram a mediana da % de percursos de teste sobrevividos (8 execuções por linha). Linhas = jogo do treino; colunas = jogo do teste.

| treinado em ↓ / testado em → | padrão | vão 120 | vão 100 | gravidade 0,8 | gravidade 0,4 | velocidade 4 | espaçamento 180 |
|---|---:|---:|---:|---:|---:|---:|---:|
| padrão | 83% | 0% | 0% | **100%** | 3% | 0% | 0% |
| vão 120 | 87% | 37% | 0% | 100% | 7% | 0% | 0% |
| vão 100 | 70% | 37% | 0% | 100% | 3% | 0% | 0% |
| velocidade 4 | 93% | 0% | 0% | 100% | 30% | 0% | 0% |
| espaçamento 180 | 93% | 0% | 0% | 100% | 30% | 0% | 0% |
| *oráculo (10 sementes)* | *10/10* | *10/10* | *10/10* | *10/10* | *10/10* | *10/10* | *10/10* |
| *melhor regra escrita à mão* | *70%* | *20%* | *0%* | *70%* | *10%* | *0%* | *0%* |

- **Consulte o oráculo antes de culpar a rede.** Todas as variantes têm solução. As células com 0% são falhas de uma política *reativa* (que decide só com base no frame atual, sem planejar). A regra escrita à mão falha nos mesmos lugares.
- **Gravidade maior se transfere perfeitamente**, melhor até que o próprio jogo de treino. Explicação provável (não testada à parte): um pássaro mais pesado responde mais rápido a "parar de bater as asas", então a mesma regra de limiar passa menos do ponto. Isso combina com a §8, onde as mortes vêm de passar do ponto nas descidas.
- **Gravidade menor, canos mais rápidos e espaçamento menor quebram a rede.** Os três exigem antecipação (começar a se mover antes de o vão chegar), e a regra aprendida não faz isso.
- **Treinar no jogo mais difícil se transfere de volta para o mais fácil** (velocidade 4 → padrão 93%), mesmo quando nunca resolve o próprio jogo de treino. É um indício leve a favor da hipótese de saturação da §5: um jogo mais difícil mantém o sinal de aptidão informativo por mais tempo.

---

## 8. Abrindo a caixa (`npm run inspect`)

Requer ter rodado `npm run ga` antes (ele salva o campeão em `out/champion.json`).

A **superfície de decisão** do campeão 5-6-1 treinado: a probabilidade de bater as asas para cada combinação de distância vertical até o vão (linhas) × velocidade (colunas). É um "mapa" de quando a rede bate as asas.

```
 dy1 = (gapY - y)/H         vy: -8 ........................... +12
   0.30 v (vão abaixo)                                               
   ...                                                               
   0.02 v                                                            
  -0.02 ^   .  .  .  .  .  .  .  .  .  .  .  .  .  .  .  .  .  .  .  .  .
  -0.10 ^   +  +  +  +  +  +  +  +  +  +  +  +  +  +  +  +  +  +  +  +  .
  -0.18 ^   #  #  #  #  #  #  #  #  #  #  #  #  #  #  #  +  +  +  +  +  +
  -0.30 ^   #  #  #  #  #  #  #  #  #  #  #  #  #  #  #  #  #  #  #  #  #
            (# > 0,9, + 0,5–0,9, . 0,1–0,5, vazio < 0,1)
```

**A rede aprendeu uma única regra: "bata as asas quando o vão estiver mais de ~60 px acima de mim". Ela ignora a velocidade.** As linhas são iguais em qualquer vy (a cor não muda da esquerda para a direita). Os pesos confirmam: os maiores pesos da primeira camada estão todos em `dy1` (−4,39, −2,97, −2,01, −1,69), e os de `vy` são pequenos. Por isso uma rede sem camada oculta funciona (§5) e tirar a velocidade não faz falta (§6). A camada oculta de 6 neurônios é quase toda redundante.

Onde ela morre (300 percursos novos, 198 sobreviveram até o limite). Uma "transição" é a passagem de um cano para o próximo; a coluna da esquerda é o tamanho do salto vertical entre os dois vãos:

| Salto até o próximo vão | Transições | Mortes | Taxa de morte |
|---|---:|---:|---:|
| **desce 200–330 px** | 2540 | 59 | **2,32%** |
| desce 100–200 | 5463 | 0 | 0,00% |
| ±100 | 16953 | 12 | 0,07% |
| sobe 100–200 | 5371 | 6 | 0,11% |
| sobe 200–330 | 2599 | 25 | 0,96% |

**Eu previ que as mortes se concentrariam nas grandes subidas. Elas se concentram nas grandes descidas.** Ao cair 200+ px até um vão baixo, o pássaro chega a 12 px/frame. Uma regra que ignora a velocidade começa a frear na mesma altura, esteja o pássaro flutuando ou despencando, então uma queda rápida passa do ponto e bate no cano de baixo. Grandes descidas são só ~8% das transições. O algoritmo genético obtém quase a aptidão máxima sem resolvê-las, então a seleção nunca pressiona a rede a usar vy. A rede *consegue* representar a correção; o sinal de treino é que nunca pede por ela.

---

## 9. Abordagem nº 2: gradiente de política (`npm run reinforce`)

A mesma rede 5-6-1, treinada com REINFORCE + Adam em vez de seleção. (**Adam** é um otimizador: a regra que transforma o gradiente em um ajuste dos pesos, com passos de tamanho adaptado para cada peso.)

Termos usados aqui:
- **lr** (taxa de aprendizado): o tamanho de cada passo de ajuste. Pequena demais = não sai do lugar; grande demais = instável.
- **γ** (gama, desconto): quanto uma recompensa futura vale em relação a uma imediata. Com γ = 0,97, cada decisão é "culpada" principalmente pelo que acontece nas ~30 decisões seguintes.
- **lote** (batch): quantas partidas são jogadas antes de cada ajuste.
- **repetição de ação** (action repeat): a rede decide a cada k frames, em vez de a cada frame.
- **estocástica** vs **gulosa**: a estocástica sorteia a ação (usada no treino, para explorar); a gulosa sempre escolhe a mais provável (usada no teste, a que você usaria de verdade).

Uma execução (lr 0,01, γ 0,97 por decisão, lote 16, decide a cada 3 frames, p(bater) inicial ≈ 0,12):

```
update   stoch   p(flap)    frames   greedy test
   300     3.8    0.104      0.80M   solved   0%     ← aqui o algoritmo genético já tinha resolvido o treino
   400    19.1    0.126      1.77M   solved  83%
  1000    97.9    0.128     48.59M   solved  77%
  2000   123.2    0.142    180.90M   solved  80%      (67 s)
```

Colunas: `update` = nº do ajuste; `stoch` = canos médios da política estocástica no treino; `p(flap)` = probabilidade média de bater as asas; `frames` = custo acumulado; `greedy test` = política gulosa nos percursos de teste.

Variantes (`npm run reinforce -- --compare=1 --runs=3`, 600 ajustes cada, um valor por execução):

| Variante | teste resolvido no final | frames até o primeiro ≥80% |
|---|---|---|
| padrão (viés −2, repetição 3, γ 0,97) | 67% 77% 67% | 1,4M 1,5M 1,7M |
| initBias 0 (p(bater)=0,5 no início) | 77% 77% 63% | 2,1M 2,4M 2,0M |
| **repetição 1 (decide a cada frame)** | **87% 90% 87%** | 5,2M 3,0M 3,4M |
| repetição 1, γ 0,99 | 87% 90% 87% | 7,1M 6,6M 3,0M |
| γ 0,8 (horizonte curto) | 63% 63% 73% | 2,0M 1,8M 3,8M |
| lr 0,001 | 0% 0% 0% | nunca (em 600 ajustes) |
| lr 0,05 | 83% 87% 90% | 9,4M 0,4M 3,0M |

- **Eu previ que p(bater)=0,5 no início falharia, e não falhou.** É mais lento (~2,2M vs 1,5M frames), mas aprende. Com p=0,5, todo pássaro bate no teto, então todas as partidas parecem iguais. Mesmo assim, "bateu as asas um pouco menos" sobrevive alguns frames a mais, e a vantagem normalizada capta essa pequena diferença.
- **A repetição de ação troca velocidade por qualidade final.** Decidir a cada 3 frames chega a 80% umas 2× mais cedo, porque há menos decisões entre as quais distribuir o crédito. Decidir a cada frame termina mais alto (87–90% vs 67–77%) porque tem controle mais fino. Nenhuma das duas chega a 100%.
- **A taxa de aprendizado é o botão mais sensível.** 0,001 não aprende nada dentro do orçamento. 0,05 é a melhor no resultado final, mas a mais variável (de 0,4M a 9,4M frames para chegar a 80%).
- O número final não é o melhor número. Execuções que tocaram 80% muitas vezes terminaram em 67%: o REINFORCE "deriva" (piora depois de melhorar) a menos que algo guarde o melhor ponto. O elitismo do algoritmo genético faz isso de graça.

**Algoritmo genético vs gradiente de política neste problema:**

| | Neuroevolução | REINFORCE |
|---|---|---|
| Frames até ~80% no teste | ~0,8M (padrão) | ~1,5M (padrão), 3–5M (decisão a cada frame) |
| Tempo de relógio | 0,2 s | ~10 s até 80%; 67 s para 2000 ajustes |
| O que o quebrou | sem pressão seletiva (0%) | taxa de aprendizado baixa demais (0%) |
| Guarda a melhor solução | sim (elitismo) | não, deriva (67% no final depois de tocar 80%) |
| Platô | ~80–90% | ~67–90% |
| Escala para 10M+ parâmetros | não: mutação aleatória em alta dimensão quase nunca aponta morro acima | sim: é assim que modelos grandes são treinados |

**Os dois métodos (e a regra escrita à mão) empacam em torno de 80%, enquanto o oráculo mostra que 100% é possível.** Quando três otimizadores muito diferentes param no mesmo nível, a causa provavelmente está no que eles têm em comum: uma política reativa com estas entradas e este sinal de aptidão. A escolha entre algoritmo genético e gradiente não é a causa.

---

## 10. O que foi difícil, o que foi surpreendente

**Difícil:**
- Distinguir uma *política ruim* de um *percurso impossível*. Só consegui depois de construir o oráculo.
- Ler os resultados do algoritmo genético. Uma única execução diz muito pouco: a mesma configuração dá de 57% a 97% no teste dependendo da semente. Toda afirmação aqui vem de medianas de 8–10 execuções.
- A atribuição de crédito no REINFORCE. A decisão que mata o pássaro vem 20–40 frames antes da batida, então a taxa de decisão e o γ precisam ser ajustados juntos.

**Surpreendente (eu previ o contrário):**
1. Entradas cruas, sem normalização, funcionaram *melhor* com o algoritmo genético (§6).
2. As mortes vêm das grandes descidas, não das grandes subidas (§8).
3. A rede treinada ignora completamente a velocidade (§8).
4. Gravidade maior se transfere *melhor* que o próprio jogo de treino (§7).
5. A regra escrita à mão precisou de duas tentativas. A versão óbvia resolve 0% dos percursos (§3).
6. Começar o REINFORCE com p(bater)=0,5 ainda aprende, só que mais devagar (§9).

---

## 11. Propostas de melhoria / próximos passos

1. **Atacar a saturação diretamente.** Aumentar o limite e usar uma aptidão que continue subindo, como canos em 20 percursos, ou treinar com um currículo (encolher o vão conforme a população melhora). A §7 sugere que isso funciona. *Teste:* o resultado no teste chega a 100%?
2. **Dar memória ou antecipação à política.** Empilhar as 2–3 últimas observações (assim a velocidade é aprendida implicitamente) ou mostrar o `dy` até o vão seguinte mais cedo. O oráculo mostra que o ingrediente que falta é a antecipação.
3. **Trocar o REINFORCE por PPO, ou adicionar uma linha de base aprendida (uma rede que estima o valor de cada estado).** A normalização pela média do lote é a linha de base mais grosseira que existe.
4. **NEAT** (Stanley & Miikkulainen 2002): evoluir também a topologia (quantos neurônios e quais ligações). A §5 sugere que ela encolheria até quase nada, e seria interessante ver isso.
5. **Código:** `evolve()` reavalia a elite a cada geração, o que é correto com aptidão ruidosa, mas custa 4% da computação. Guardar em cache nas execuções com percursos fixos seria uma mudança pequena e mensurável.

## 12. Exercícios de repetição (de memória)

Seguindo o método de POC, reconstrua estes trechos de memória, sem olhar, até saírem limpos:

- `nn.ts` forward + backward, até a checagem de gradiente passar na primeira tentativa (`impl_1..impl_10`).
- `nextGeneration()`: torneio, cruzamento, mutação, elitismo.
- O ajuste do REINFORCE: retornos acumulados, normalização, `(a − p) · Â` → backward → Adam.
- A busca do conjunto alcançável do oráculo.

---

## Glossário

| Termo | Significado |
|---|---|
| **Ablação** | Experimento que muda uma única peça de cada vez para medir o efeito dela. |
| **Adam** | Otimizador: regra que usa o gradiente para ajustar os pesos, com passo adaptado para cada peso. |
| **Algoritmo genético (GA)** | Método de busca inspirado na evolução: população, seleção, cruzamento, mutação. |
| **Aptidão (fitness)** | A "nota" de um indivíduo no algoritmo genético. Aqui, frames sobrevividos. |
| **Aptidão moldada (shaped)** | Aptidão com um bônus extra (morrer perto do vão) para desempatar e guiar a busca no começo. |
| **Ativação (função de)** | Função não linear aplicada à saída de cada neurônio (tanh, relu). Sem ela, a rede seria só uma soma. |
| **Ativação (valor)** | O número que um neurônio produz para uma entrada específica. |
| **Atribuição de crédito** | O problema de descobrir qual decisão, entre muitas, causou um resultado. |
| **Baseline (referência)** | Política simples usada como régua para julgar se um resultado é bom. |
| **Batch (lote)** | Conjunto de exemplos ou partidas processados antes de cada ajuste de pesos. |
| **Camada oculta** | Camada de neurônios entre a entrada e a saída. |
| **Cruzamento (crossover)** | Criar um filho misturando os pesos de dois pais. |
| **Desconto (γ)** | Quanto uma recompensa futura vale em relação a uma imediata (entre 0 e 1). |
| **Determinístico** | Mesmas condições → sempre o mesmo resultado. |
| **Elitismo** | Copiar os melhores indivíduos para a próxima geração sem alteração. |
| **Episódio** | Uma partida completa, do início até a morte ou o limite de frames. |
| **Estocástica / gulosa** | Política que sorteia a ação / política que sempre escolhe a ação mais provável. |
| **Exploração** | Tentar ações diferentes do habitual para descobrir se há algo melhor. |
| **Features (observações)** | Os números que a rede recebe como entrada. |
| **Feedforward** | Rede em que a informação vai só da entrada para a saída, sem memória do passado. |
| **Frame** | Um passo de tempo do jogo. |
| **Generalização** | Funcionar bem em situações que não estavam no treino. |
| **Geração** | Uma rodada do algoritmo genético: avaliar todos e criar a próxima população. |
| **Gradiente** | Para cada peso, quanto e em que direção o resultado muda se o peso mudar um pouco. |
| **Held-out (reservado)** | Dados ou percursos separados para o teste, nunca usados no treino. |
| **Logit** | A saída "crua" da rede, antes de virar probabilidade pela sigmoid. |
| **Maldição do vencedor** | O melhor de muitos candidatos avaliados com ruído tende a ter tido sorte; o desempenho real é pior. |
| **MLP** | Perceptron multicamadas: o tipo mais simples de rede neural, com camadas totalmente conectadas. |
| **Mutação** | Alteração aleatória pequena nos pesos de um filho. |
| **Neuroevolução** | Treinar redes neurais com algoritmos evolutivos em vez de gradientes. |
| **Normalização** | Reescalar os valores para que fiquem perto de -1..+1. |
| **Oráculo** | Aqui: programa que testa todas as sequências de ações e diz, com certeza, se um percurso tem solução. |
| **Parâmetros** | Todos os pesos e vieses da rede: os números que o treino ajusta. |
| **Peso** | Número que diz quanto uma entrada influencia um neurônio (e em que direção). |
| **Política (policy)** | A estratégia do jogador: função de "estado do jogo" para "ação". |
| **Política reativa** | Política que decide só pelo que vê agora, sem memória e sem planejar. |
| **REINFORCE** | O algoritmo de gradiente de política mais simples (Williams, 1992). |
| **Retropropagação (backprop)** | Algoritmo que calcula o gradiente de todos os pesos de uma vez, de trás para frente, pela regra da cadeia. |
| **Retorno** | Soma (descontada) das recompensas que vieram depois de uma decisão. |
| **Saturação (tanh)** | Quando a entrada da tanh é tão grande que a saída fica travada em ±1 e quase não muda. |
| **Saturação (aptidão)** | Quando todos os bons indivíduos atingem a nota máxima e a seleção não consegue mais distingui-los. |
| **Semente (seed)** | Número inicial do gerador aleatório; a mesma semente reproduz exatamente o mesmo "acaso". |
| **Sigmoid** | Função que converte qualquer número em uma probabilidade entre 0 e 1. |
| **Superfície de decisão** | Mapa de qual ação a rede escolhe para cada combinação de entradas. |
| **Taxa de aprendizado (lr)** | Tamanho de cada passo de ajuste dos pesos. |
| **Torneio** | Seleção que sorteia k indivíduos e escolhe o melhor deles como pai. |
| **Vantagem (advantage)** | Quanto o resultado depois de uma decisão foi melhor (ou pior) que o normal. |
| **Viés (bias)** | Número somado à soma ponderada de um neurônio; um ajuste fixo independente das entradas. |

## Referências

- Williams, R. J. (1992). *Simple statistical gradient-following algorithms for connectionist reinforcement learning.* Machine Learning 8. (REINFORCE)
- Kingma & Ba (2014). *Adam: A Method for Stochastic Optimization.*
- Salimans et al. (2017). *Evolution Strategies as a Scalable Alternative to Reinforcement Learning.* (quando a evolução *escala*)
- Such et al. (2017). *Deep Neuroevolution: Genetic Algorithms Are a Competitive Alternative for Training Deep Neural Networks for RL.*
- Stanley & Miikkulainen (2002). *Evolving Neural Networks through Augmenting Topologies* (NEAT).
- Sutton & Barto, *Reinforcement Learning: An Introduction*, 2ª ed., cap. 13 (gradiente de política, linhas de base).
