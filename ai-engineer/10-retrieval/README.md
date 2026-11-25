# 10-retrieval

Exemplo do tópico 10 ([Qualidade da busca](../10-retrieval-quality.md)): uma central de ajuda com 16 artigos e 12 perguntas com o documento certo marcado. Compara BM25, vetores, híbrido (RRF), reescrita da pergunta e reranking com recall@3, MRR e acerto@1.

```sh
ollama pull nomic-embed-text
npm install
npm run eval -- --sem-llm                          # bm25, vetor e híbrido (grátis)
export ANTHROPIC_API_KEY=sk-ant-...
npm run eval                                       # + reescrita e rerank (24 chamadas ao Claude)
npm run search -- "deu ERR-4021"                   # top 3 de cada método, lado a lado
```
