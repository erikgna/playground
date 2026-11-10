# flappy: uma rede neural aprende a jogar Flappy

Uma rede neural feita do zero aprende a jogar um jogo estilo Flappy Bird. Tudo em Rust, **sem nenhuma biblioteca**, para dar para ver cada peça.

**O que foi aprendido e os resultados: [POC.md](POC.md).** Este arquivo só explica como rodar.

## Como rodar

Precisa do Rust instalado (`cargo`).

```
cargo build --release

cargo run --release -- sanity            # testa se o código está certo
cargo run --release -- baselines         # notas de jogadores que não aprendem
cargo run --release -- ga                # treina com evolução e salva a melhor rede
cargo run --release -- ablation          # muda um ajuste por vez (~1,5 min)
cargo run --release -- inputs            # testa o que a rede enxerga
cargo run --release -- generalize        # treina num jogo, testa em outros
cargo run --release -- oracle-variants   # esses outros jogos têm solução?
cargo run --release -- reinforce         # treina com gradiente (REINFORCE)
cargo run --release -- inspect           # mostra o que a rede aprendeu (rode `ga` antes)
cargo test --release                     # testes
```

Dá para mudar ajustes assim: `cargo run --release -- ga --hidden=2 --seed=7`.
Os ajustes de cada experimento estão no topo do arquivo dele, em `src/experiments/`.

## Onde ficam os resultados

- **`results/`**: tudo o que cada experimento imprime, com data e hora. Desligue com `--save=0`.
- **`out/champion.json`**: a melhor rede do `ga`. É o que o `inspect` lê.

## Os arquivos

| Arquivo | O que faz |
|---|---|
| `src/game.rs` | O jogo (sem tela). |
| `src/features.rs` | O que a rede "enxerga" do jogo. |
| `src/nn.rs` | A rede neural. |
| `src/neuroevolution.rs` | Treino jeito 1: evolução. |
| `src/reinforce.rs` | Treino jeito 2: gradiente (REINFORCE). |
| `src/oracle.rs` | Descobre se um percurso tem solução. |
| `src/policies.rs` | Jogadores simples que não aprendem (para comparar). |
| `src/sim.rs` | Joga partidas e calcula as notas. |
| `src/rng.rs` | Sorteios com semente (sempre repetíveis). |
| `src/cli.rs` | Lê os `--ajustes` e salva a saída em `results/`. |
| `src/experiments/` | Um arquivo por experimento. |

## Se der erro de link no macOS

Com o macOS 27 e Command Line Tools antigas, o link pode falhar (`tapi error: ... arm64e`). Use um SDK anterior:

```
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo build --release
```

Atualizar as Command Line Tools também resolve.

## Origem

Começou em TypeScript e foi passado para Rust dando exatamente os mesmos números. A versão antiga está no histórico do git (commit `f0ff2c6`). Por isso alguns trechos do código garantem que os números batem com os do TypeScript.
