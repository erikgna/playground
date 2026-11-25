# 10. Qualidade da busca: RAG além do básico

Pré-requisitos: tópicos [4](04-embeddings-rag.md) (embeddings e RAG) e [8](08-evals-safety.md) (evals). Código do tópico: [`10-retrieval/retrieval.ts`](10-retrieval/retrieval.ts)

## A ideia em uma frase

No RAG, **se o documento certo não chega no prompt, nenhum prompt bom salva a resposta**. O tópico 4 montou a busca por vetores. Este tópico **mede** a busca sozinha e testa quatro jeitos de melhorá-la: busca por palavras, juntar as duas buscas, reescrever a pergunta e reordenar os resultados.

> Analogia: um bibliotecário. A busca por vetores é o que entende "quero um livro triste sobre guerra". A busca por palavras é o que acha "ISBN 978-85-359". Um bom bibliotecário faz as duas e, antes de entregar, folheia os candidatos para ver qual responde mesmo.

```
 pergunta ──▶ reescrever (opcional) ──▶ 3-4 versões da pergunta
                                              │
                         ┌────────────────────┴────────────────────┐
                         ▼                                         ▼
                 BM25 (palavras)                            vetores (significado)
                         └─────────── RRF (junta as listas) ───────┘
                                              │
                                     8 melhores candidatos
                                              │
                                    reranker (lê e dá nota)
                                              │
                                     3 melhores → prompt
```

---

## 10.1 Meça a busca separado da resposta

Quando o RAG erra, o erro está em um de dois lugares:

| Onde errou | Sintoma | Conserto |
|---|---|---|
| **Na busca** | O documento certo não estava no contexto | Este tópico |
| **Na resposta** | O documento estava lá, mas o modelo errou ou ignorou | Prompt (tópico 2), contexto (tópico 5) |

O tópico 4 já mostrava os trechos recuperados antes da resposta por isso. Aqui vamos além: um **eval só da busca**. Cada caso é uma pergunta e **quais documentos deveriam aparecer**:

```ts
{ pergunta: "perdi o celular e não consigo entrar", relevantes: ["kb-05"] }
```

Não precisa do modelo para avaliar: é só ver se o id está na lista. É barato, rápido e determinístico, então dá para rodar a cada mudança de chunking, de modelo de embedding ou de parâmetro.

### As métricas

| Métrica | Pergunta que responde | Conta |
|---|---|---|
| **recall@3** | O documento certo chegou no prompt? | Dos relevantes, quantos estão no top 3 |
| **MRR** | Quão no alto ele ficou? | 1 / posição do primeiro relevante (1º = 1, 2º = 0,5, 3º = 0,33) |
| **acerto@1** | O primeiro resultado é o certo? | 1 ou 0 |

**recall@k é a que mais importa para RAG**: o modelo lê os k trechos, então tanto faz se o certo veio em 1º ou em 3º. MRR importa quando k é pequeno ou o contexto é caro.

---

## 10.2 BM25: busca por palavras

Busca por vetores entende sinônimos, mas é ruim com **termos exatos**: códigos de erro, nomes de produto, siglas, números. Para o embedding, "ERR-4021" e "ERR-4012" são quase iguais.

O **BM25** é o algoritmo clássico de busca por palavras (o que existe por baixo do Elasticsearch). Ele dá pontos para cada palavra da pergunta que aparece no documento, com dois ajustes:

- **Palavra rara vale mais.** "4021" aparece em 1 documento, "relatório" em vários. Achar "4021" diz muito mais.
- **Documento longo não ganha só por ser longo.** O score é normalizado pelo tamanho.

| | BM25 | Vetores |
|---|---|---|
| "deu ERR-4021" | ✓ acha pelo código | Pode se perder |
| "quero parar de pagar" (o artigo diz "cancelar assinatura") | ✗ nenhuma palavra em comum | ✓ entende o sentido |
| Custo | Quase zero, sem modelo | Precisa gerar embeddings |

Um não substitui o outro: eles erram em perguntas **diferentes**. É isso que torna a combinação boa.

---

## 10.3 Busca híbrida: juntar as duas listas com RRF

Como juntar uma lista do BM25 (scores de 0 a ~10) com uma de vetores (cosseno de 0 a 1)? Os números não são comparáveis.

O **Reciprocal Rank Fusion (RRF)** ignora o score e usa só a **posição**:

```
pontos(doc) = soma, em cada lista, de 1 / (60 + posição)
```

Um documento que aparece em 2º no BM25 e em 3º nos vetores ganha de um que aparece em 1º em uma só lista e não aparece na outra. O 60 é uma constante que suaviza: o 1º lugar não domina tudo.

É simples, quase não tem o que ajustar (o 60 raramente precisa mudar) e quase sempre ganha dos dois métodos sozinhos. **É o primeiro passo depois do RAG básico.** Bancos como Postgres (pgvector + full-text), Elasticsearch e a maioria dos bancos de vetores já fazem busca híbrida.

---

## 10.4 Reescrever a pergunta

O cliente escreve com as palavras dele. Os documentos usam as palavras da empresa. Uma chamada ao modelo **antes** da busca gera versões da pergunta com outros termos:

```
"quero parar de pagar"
  → "cancelar assinatura"
  → "encerrar plano e interromper cobrança"
  → "como cancelar o pagamento recorrente"
```

Buscamos todas as versões e juntamos com RRF.

| Prós | Contras |
|---|---|
| Resolve a diferença de vocabulário | Uma chamada a mais **antes** da busca: aumenta o tempo até a primeira palavra |
| Ajuda em pergunta vaga ou mal escrita | Pode "inventar" um sentido que o usuário não quis |

Variações conhecidas: **HyDE** (o modelo escreve uma resposta falsa e você busca por ela) e decompor perguntas compostas em várias perguntas simples.

---

## 10.5 Reranking: ler antes de entregar

A busca compara a pergunta com cada documento **de longe**: um vetor contra outro, ou palavras contra palavras. É rápida justamente por isso.

O **reranker** lê a pergunta **junto** com cada candidato e julga se ele responde. É bem mais preciso e bem mais caro, então só dá para fazer com poucos candidatos:

```
busca larga (barata)  →  8 candidatos  →  reranker (caro)  →  3 melhores
```

No código, o reranker é o Claude dando nota de 0 a 3 para cada candidato. Em produção, é comum usar um **modelo de rerank dedicado** (Cohere Rerank, Voyage) ou um modelo barato: rerank é uma tarefa simples de classificação (tópico 9).

O reranker só reordena o que a busca trouxe. **Se o documento certo não estava entre os 8, o reranker não o encontra.** Por isso recall@8 da busca larga importa tanto quanto a nota do reranker.

---

## 10.6 Qual usar?

| Situação | Comece com |
|---|---|
| Qualquer RAG | Híbrido (BM25 + vetores). Quase sempre vale |
| Muitos códigos, nomes, siglas | Garanta o BM25 no híbrido |
| Usuários escrevem diferente dos documentos | Reescrita |
| O certo aparece no top 10 mas não no top 3 | Reranking |
| Nada disso ajudou | Volte ao chunking (tópico 4): o pedaço certo talvez nem exista |

E sempre: **meça cada mudança com o eval da busca**. Técnicas que ajudam em um conjunto de documentos pioram em outro.

---

## Rodando o código

Precisa do Ollama com o modelo de embedding do tópico 4:

```sh
ollama pull nomic-embed-text
cd 10-retrieval
npm install
npm run eval -- --sem-llm      # bm25, vetor e híbrido: grátis, sem chave da API
```

Saída real desta base (a sua deve dar igual ou muito parecida):

```
12 perguntas | top 3 vai para o prompt

método       recall@3  MRR    acerto@1  tempo
bm25         0.54       0.53   0.50      1 ms
vetor        0.67       0.60   0.50      1697 ms
hibrido      0.71       0.74   0.67      1 ms

perguntas em que o documento certo NÃO chegou no top 3:
  bm25         "perdi o celular e não consigo entrar", "quero parar de pagar", "como recebo meu dinheiro de volta?", "o pagamento não passou", "dar acesso só de leitura para um colega", "como validar se o webhook veio de vocês?"
  vetor        "perdi o celular e não consigo entrar", "como recebo meu dinheiro de volta?", "dar acesso só de leitura para um colega", "planilha com muitas linhas não baixa"
  hibrido      "perdi o celular e não consigo entrar", "como recebo meu dinheiro de volta?", "o pagamento não passou", "dar acesso só de leitura para um colega"
```

Repare: o BM25 sozinho é o pior, mas é ele que acha "planilha com muitas linhas não baixa" (palavra "linhas") quando os vetores não acham. Juntos, ganham dos dois. Mas não em toda pergunta: "o pagamento não passou" o vetor achava e o híbrido perdeu, porque o BM25 trouxe só "Nota fiscal" (que tem a palavra "pagamento"), e ela empurrou "Cartão recusado", que estava em 3º no vetor, para fora do top 3. Por isso se mede a média **e** se olha caso a caso. (O tempo do vetor é a 1ª rodada gerando embeddings; depois fica em `embeddings.json`.)

Agora com reescrita e rerank (24 chamadas ao Claude):

```sh
export ANTHROPIC_API_KEY=sk-ant-...
npm run eval
```

Os métodos `+reescrita` e `+rerank` aparecem na tabela. Quais perguntas eles resolveram? Qual método resolveu cada uma?

Uma pergunta, os 3 primeiros de cada método:

```sh
npm run search -- "deu ERR-4021"
npm run search -- "perdi o celular e não consigo entrar"
```

## Experimente

1. Rode `npm run search -- "perdi o celular e não consigo entrar" --sem-llm`. Por que o BM25 trouxe o artigo de SSO? (Dica: qual palavra da pergunta aparece nele?)
2. Mude o 60 do `rrf()` para 1 e para 1000. O que muda na tabela?
3. Mude `K` para 5. O recall sobe? E o custo de cada resposta do RAG?
4. Crie 3 perguntas novas para o eval, com palavras que nenhum artigo usa. Qual método sofre mais?
5. Troque o `MODEL` (usado na reescrita e no rerank) por `claude-haiku-5-5`. A tabela piora? Quanto mais barato fica (tópico 9)?
6. Ponha `RERANK_CANDIDATES = 3`. O rerank ainda ajuda? Por quê?

## Resumo

- **Meça a busca separado da resposta.** Um eval de "pergunta → documentos certos" é barato e não precisa de LLM.
- **recall@k** é a métrica principal do RAG: o certo chegou no prompt?
- **BM25** acha termos exatos, **vetores** acham sentido. Eles erram em perguntas diferentes.
- **Híbrido com RRF** junta as listas pela posição. É o primeiro passo depois do RAG básico.
- **Reescrita** resolve vocabulário diferente, mas adiciona uma chamada antes da busca.
- **Reranking** lê os candidatos e reordena. Só melhora o que a busca larga já trouxe.
