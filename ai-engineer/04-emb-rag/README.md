# 04-emb-rag

Exemplo do tópico 4 ([Embeddings & RAG](../04-embeddings-rag.md)): "chat with my notes" sem framework, em um arquivo (`rag.ts`).

```sh
ollama pull nomic-embed-text            # embeddings locais
npm install
npm run index                           # notes/*.md → index.json
npm run search -- "qual porta do postgres?"   # só a busca (sem API)
ANTHROPIC_API_KEY=sk-ant-... npm run ask -- "qual porta do postgres?"
```
