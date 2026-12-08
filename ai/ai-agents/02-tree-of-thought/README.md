# 02-tree-of-thought

Exemplo da lição 2 ([Chain of Thought vs Tree of Thoughts](../02-tree-of-thought.md)): o jogo do 24 resolvido por força bruta (o gabarito), por uma chamada direta, por CoT e por Tree of Thoughts (propor → avaliar → podar), com e sem avaliador perfeito.

```sh
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
npm run resolver                   # sem API: tamanho da árvore e quais puzzles são difíceis
npm run direto -- 3 3 8 8
npm run cot -- 3 3 8 8
npm run tot -- 3 3 8 8
npm run tot -- --oraculo 3 3 8 8   # avaliador = código: o teto do método
npm run comparar                   # 6 puzzles × 5 estratégias
```
