# Port em Rust

A mesma POC (rede neural do zero, jogo estilo Flappy, neuroevolução vs REINFORCE, oráculo exato), reescrita em Rust **sem nenhuma dependência**. Cada arquivo espelha o arquivo TypeScript de mesmo nome em `../src/`. As explicações didáticas longas continuam lá. Aqui os comentários resumem a ideia e apontam o que muda por causa da linguagem.

O objetivo do port é ser **fiel**: mesma semente, mesmos números. Isso permite comparar as duas versões linha por linha (ver [Paridade com o TS](#paridade-com-o-ts)).

## Como rodar

```
cd rust
cargo build --release

cargo run --release -- sanity            # 00  gradiente, determinismo, oráculo, paridade do gerador
cargo run --release -- baselines         # 01
cargo run --release -- ga                # 02  salva out/champion.json
cargo run --release -- ablation          # 03
cargo run --release -- inputs            # 04
cargo run --release -- generalize        # 05
cargo run --release -- oracle-variants   # 05b
cargo run --release -- reinforce         # 06
cargo run --release -- inspect           # 07  lê out/champion.json
cargo test --release                     # testes unitários (formatação igual ao toFixed do JS)
```

Os nomes e os argumentos `--chave=valor` são os mesmos dos scripts npm. Aqui não é preciso o `--` extra do npm, só o que separa os argumentos do `cargo`: `cargo run --release -- ga --hidden=2 --seed=7`.

A saída vai para `rust/results/` (desligue com `--save=0`), e o campeão vai para `rust/out/champion.json`. É o mesmo formato JSON da versão TS, então dá para importá-lo no visualizador (`../web/index.html`).

### Se o link falhar no macOS

Com as Command Line Tools de 2025 e o SDK do macOS 27, o `ld` não reconhece os arquivos `.tbd` do SDK novo (`tapi error: malformed file ... unknown architecture arm64e.x1-macos`). O código compila; só o link falha. Aponte para um SDK anterior:

```
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo build --release
```

Atualizar as Command Line Tools também deve resolver.

## Mapa dos arquivos

| Rust | TS | O que muda na forma |
|---|---|---|
| `src/rng.rs` | `rng.ts` | `Rng` é uma struct `Copy` em vez de uma closure. Os `>>> 0`/`Math.imul` do JS viram `wrapping_add`/`wrapping_mul` explícitos. |
| `src/game.rs` | `game.ts` | `Pipe` ganhou um `id`. Em TS, o 07 compara canos pela referência do objeto, e em Rust os canos são cópias. |
| `src/nn.rs` | `nn.ts` | `predict()` usa dois arrays na pilha em vez de buffers guardados no objeto, então funciona com `&self` (camadas de até 64 neurônios). |
| `src/features.rs` | `features.ts` | `observe()` escreve em um buffer de quem chama (não aloca por frame). O ruído com estado fica em uma `Cell<Rng>`, compartilhada como a closure do TS. |
| `src/sim.rs` | `sim.ts` | Uma política é qualquer `FnMut(&Game) -> bool`. Por isso `run_episode`/`evaluate` são genéricas, e o compilador embute a política no laço. |
| `src/policies.rs` | `policies.ts` | — |
| `src/oracle.rs` | `oracle.ts` | Configuração fora da grade vira `Err` em vez de exceção. |
| `src/neuroevolution.rs` | `neuroevolution.ts` | `sort_by` é estável como o `sort` do V8, então empates escolhem a mesma elite. |
| `src/reinforce.rs` | `reinforce.ts` | — |
| `src/cli.rs` | `cli.ts` | A macro `say!` substitui o `console.log` interceptado. `to_fixed()` reproduz o `toFixed` do JS (ver abaixo). |
| `src/main.rs`, `src/experiments/` | `experiments/*.ts` | Um binário só, e o primeiro argumento escolhe o experimento. |

## Paridade com o TS

Comparei a saída dos dois (`--save=0`, mesmos argumentos padrão), ignorando só as linhas de tempo:

| Experimento | Linhas diferentes |
|---|---|
| `sanity` | só o último dígito do erro do gradcheck relu (2.21e-12 vs 2.44e-12), mais a checagem extra do gerador |
| `baselines`, `ga`, `inspect`, `reinforce`, `ablation`, `inputs`, `generalize` | **nenhuma** |
| `reinforce --compare=1` | 1 linha: `lr 0.05` termina em 87/80/87/83% (TS: 83/87/90/90%). As outras 6 variantes e os "frames até ≥80%" batem. |

O que é bit a bit idêntico: o gerador (`mulberry32`), a sequência de canos, a física e toda a lógica com inteiros.

O que **não** é idêntico: `ln`, `cos`, `tanh`, `exp` e `pow`. O V8 usa a própria implementação (um port do fdlibm), e o Rust chama a libm do macOS. Medi as duas em 200 mil entradas, e elas discordam no último bit (1 ulp) em 5–18% dos casos. Na maioria das vezes isso não muda nada, porque o resultado só muda se a diferença virar uma decisão discreta (um `logit > 0`, um empate de aptidão). Com `lr 0.05` o treino é instável o bastante para amplificar 1 ulp até uma rede diferente. Isso é uma observação sobre o método, não um bug do port. Para paridade total, seria preciso portar o fdlibm para Rust.

A outra armadilha, que não tinha nada a ver com matemática: o `toFixed` do JS arredonda empates exatos para cima (6.25 → "6.3"), e o `{:.1}` do Rust arredonda para o par ("6.2"). As médias sobre 16 partidas do experimento 06 caem nesse caso o tempo todo. `cli::to_fixed()` reproduz o comportamento do JS e tem testes.

## Velocidade

Mesma máquina (Apple Silicon), build `--release`, um núcleo só nas duas versões, tempo total do processo:

| Experimento | Rust | TS (tsx/V8) | Ganho |
|---|---|---|---|
| `baselines` (com oráculo, 30 sementes) | 22 s | 82 s | 3,7× |
| `oracle-variants` | 46 s | 177 s | 3,9× |
| `reinforce` | 1,1 s | 3,5 s | 3,2× |
| `reinforce --compare=1` | 72 s | 238 s | 3,3× |
| `ablation` | 81 s | 136 s | 1,7× |
| `inputs` | 23 s | 44 s | 1,9× |
| `generalize` | 33 s | 51 s | 1,5× |

O ganho é menor no algoritmo genético (1,5–1,9×) porque o laço quente lá é `predict()` + `tanh`, e o JIT do V8 já compila isso muito bem. O oráculo e o REINFORCE ganham mais (mapas de bits e muitas alocações pequenas).

Próximo passo óbvio, ainda não feito: avaliar a população em paralelo (`std::thread::scope`). A avaliação é pura, então o resultado continuaria determinístico. A exceção é o observador com ruído, cujo gerador compartilhado depende da ordem.
