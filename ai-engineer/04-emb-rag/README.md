# 04-emb-rag

Exemplo do tópico 4 ([Embeddings e RAG](../04-embeddings-rag.md)): perguntar sobre as notas da pasta `notes/` e receber resposta com a fonte.

Precisa do [Ollama](https://ollama.com) rodando.

```sh
ollama pull nomic-embed-text                  # modelo de embedding local, grátis
npm install
npm run index                                 # notas → index.json
npm run search -- "qual porta do postgres?"   # só a busca (sem API)
ANTHROPIC_API_KEY=sk-ant-... npm run ask -- "qual porta do postgres?"
```
