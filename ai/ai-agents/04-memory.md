# 4. Memória de agente: lembrar, consolidar e esquecer

Pré-requisitos: tópicos [4](../ai-engineer/04-embeddings-rag.md) e [5](../ai-engineer/05-context-engineering.md) do AI Engineer. Código da lição: [`04-memory/memory.ts`](04-memory/memory.ts)

Roadmap: *Agent Memory* (curto prazo dentro do prompt, longo prazo em banco, episódica vs semântica) e *Maintaining Memory* (RAG, perfil do usuário, resumo e compressão, esquecimento e envelhecimento). Caso de uso: *personal assistant*.

## A ideia em uma frase

O modelo não lembra de nada entre chamadas: "memória" é **o que o seu código decide colocar no prompt**. A memória de longo prazo tem dois tipos diferentes, **episódica** ("o que aconteceu", cresce sempre, é recuperada por busca) e **semântica** ("o que é verdade", pequena, atualizada no lugar, vai inteira), e precisa de manutenção: resumir, consolidar e esquecer.

> Analogia: a episódica é o seu diário (cada dia uma página, você folheia procurando). A semântica é a sua agenda de contatos (um endereço por pessoa; quando ela muda, você **apaga** o antigo, não escreve outro embaixo).

```
 sessão (curto prazo: histórico no prompt)
   │  fim da sessão
   ▼
 RESUMIR ──▶ episódio {dia 20, "Marina se mudou para Recife", importância 9}
   │
   ▼
 CONSOLIDAR ──▶ fatos: cidade: Curitiba ──atualizar──▶ cidade: Recife
   │                  (o antigo vai para o histórico, não para o prompt)
   ▼
 ESQUECER (com o tempo) ──▶ some o episódio da pizza; expira o CPF
```

---

## 4.1 Os tipos de memória

Curto prazo (a conversa) vs longo prazo (guardado fora) já está no [tópico 5.2](../ai-engineer/05-context-engineering.md) do AI Engineer. O novo aqui é dividir o longo prazo em dois:

| | Episódica | Semântica (perfil) |
|---|---|---|
| O que guarda | Resumos de sessões passadas, com data | Fatos sobre o usuário: `cidade`, `dieta`, `pet` |
| Onde fica | Banco (aqui, `memoria.json`) | Banco |
| Como entra no prompt | **Recuperada**: só as k mais relevantes | **Inteira**: é pequena |
| Como muda | Só acrescenta | Adicionar / **atualizar** / **remover** |
| Pergunta que responde | "Quando ela falou do veterinário?" | "Onde ela mora agora?" |

O nome vem da psicologia (Tulving, 1972) e foi trazido para agentes por trabalhos como [Generative Agents](https://arxiv.org/abs/2304.03442) e [CoALA](https://arxiv.org/abs/2309.02427). O ponto prático: **tipos diferentes pedem operações diferentes**. Guardar tudo como episódio e recuperar por similaridade gera o problema clássico: "cidade: Curitiba" (dia 1) e "cidade: Recife" (dia 20) recuperados juntos, e o modelo escolhe um dos dois.

---

## 4.2 Recuperação: recência + importância + relevância

A fórmula do artigo Generative Agents, que o código implementa:

```
score = recência + importância + 2 × relevância

recência    = 0.99 ^ (dias desde o último ACESSO)    ← não desde a criação
importância = nota do modelo (1 a 10) / 10           ← dada uma vez, ao criar
relevância  = parecença com a pergunta                ← aqui por palavras; o ideal é embedding
```

`npm run pontuar` (sem API) mostra a mesma pergunta em 3 datas:

```
dia 60, pergunta "restaurante vegetariano para jantar":
  a rec 0.55 imp 0.7 rel 0.33 → 1.92  Marina contou que é vegetariana e mora em Curitiba.
  c rec 0.67 imp 0.9 rel 0.00 → 1.57  Marina se mudou para Recife.
  d rec 0.98 imp 0.2 rel 0.00 → 1.18  Marina reclamou do trânsito.
```

Detalhes que só aparecem rodando:

- **Sem relevância, ganha o mais recente ou o mais importante**, nenhum dos dois útil para a pergunta. Por isso o código dá peso 2 para ela.
- **"Último acesso", não "criação"**: cada vez que uma memória é recuperada, ela "rejuvenesce". O que é usado fica; o que nunca é usado desbota. É o que dá à memória um aprendizado sobre o que importa.
- **Busca por palavras é frágil.** "vegetariano" só casa com "vegetariana" porque o código corta as palavras em 6 letras (um *stemming* bem simples). "jantar" e "restaurante" nunca casam. Com embeddings (tópico 4 do AI Engineer), casariam. O código usa palavras só para rodar sem Ollama.
- **O episódio `a` diz "Curitiba"** e é o mais relevante. Se só os episódios entrassem no prompt, o assistente recomendaria restaurante em Curitiba. Quem corrige é a memória semântica: `cidade: Recife (desde o dia 20)` vai em toda chamada.

---

## 4.3 Consolidação: o modelo escolhe a operação

Ao fim de cada sessão, um modelo barato recebe **os fatos atuais + a conversa** e devolve operações (estilo [Mem0](https://arxiv.org/abs/2504.19413)):

```
dia 20  "Novidade: me mudei para Recife!"     → ~ cidade: "Curitiba" → "Recife"
dia 45  "Meu CPF é 123..."                    → + cpf: "123.456.789-09" (sensível)
dia 45  "voltei a comer peixe"                → ~ dieta: "vegetariana" → "pescetariana"
dia 60  "Esquece meu CPF, por favor."         → − remover cpf
dia 3   "Comi uma pizza ótima ontem."         → (nada: é passageiro)
```

Três decisões de design no código:

1. **Comparar com o que existe.** Sem os fatos atuais no prompt, o extrator sempre diria "adicionar", e a lista viraria um diário.
2. **Chave estável** (`cidade`, não `mora_em` num dia e `cidade_atual` no outro). A descrição do campo dá exemplos; mesmo assim, vale conferir no `npm run mostrar` se apareceram chaves duplicadas com nomes diferentes.
3. **O valor antigo vai para `history`**, não some. Não entra no prompt, mas fica para auditoria ("quando ela se mudou?"). Exceção: o que o usuário pediu para esquecer é removido de verdade.

---

## 4.4 Compressão do curto prazo

É a compactação do [tópico 5.3](../ai-engineer/05-context-engineering.md) do AI Engineer: o código mantém as 4 últimas mensagens e resume as mais antigas no system prompt. As sessões da simulação têm só 2 turnos, então ela não dispara; para ver funcionando, baixe `MAX_TURNS` para 3.

---

## 4.5 Esquecer: três regras

| Regra | Quando | No código |
|---|---|---|
| **Pedido do usuário** | "Esquece meu CPF" | Operação `remover` na consolidação: some na hora, inclusive do histórico |
| **Dado sensível expira** | Sensível e guardado há mais de 90 dias | `age()`: minimização de dados (LGPD: guardar só pelo tempo necessário) |
| **Envelhecimento** | `importância × 0.99^dias sem acesso < 1,5` | `age()`: a pizza do dia 3 some; a mudança de cidade fica muito mais tempo |

`npm run esquecer -- 180` simula a memória no dia 180 sem salvar nada:

```
  esquecido ep1 (dia 1, importância 7, último acesso dia 1): retenção 1.16
  esquecido ep2 (dia 3, importância 2, último acesso dia 3): retenção 0.34
```

O CPF não aparece aqui porque a Marina pediu para esquecer no dia 60 (regra 1). Se não tivesse pedido, ele sairia nesta etapa com `fato sensível expirado: cpf (desde o dia 45)` (regra 2).

Por que esquecer? **Custo** (menos para buscar), **qualidade** (memórias velhas e erradas confundem o modelo, o "contexto velho" do tópico 5) e **privacidade** (o que não está guardado não vaza).

---

## Rodando o código

```sh
cd 04-memory
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
```

```sh
npm run pontuar                       # sem API
npm run simular                       # 5 sessões em 60 dias → memoria.json
npm run mostrar                       # sem API
npm run perguntar -- "Que restaurante você me recomenda?"
npm run esquecer -- 180               # sem API
```

```
════════ dia 20 ════════

👤 Novidade: me mudei para Recife semana passada!
   memória: 3 fatos + 2 episódios recuperados [dia 1 (1.86), dia 3 (1.15)]
🤖 Que mudança, Marina! E o Thor, está se adaptando? Recife tem bons parques para passear com ele.

📒 episódio ep3 (importância 8): Marina contou que se mudou para Recife e está se acostumando com o calor.
   ~ cidade: "Curitiba" → "Recife"

════════ dia 60 ════════
👤 Que restaurante você me recomenda para hoje à noite?
🤖 Em Recife, para quem come peixe mas não carne, uma boa pedida é um restaurante de frutos do mar em Boa Viagem...
   − remover cpf
```

Os textos das execuções com API são ilustrativos. Os seus vão variar.

## Experimente

1. Rode `npm run simular` e depois `npm run mostrar`. As chaves ficaram estáveis (`cidade` nas duas vezes)? Ou apareceu `cidade_atual`?
2. Tire os "fatos atuais" do prompt de `consolidate` (mande só a conversa). Rode de novo e conte quantos fatos duplicados aparecem.
3. Na `memoryContext`, não mande os fatos, só os episódios. No dia 60, o assistente recomenda restaurante em qual cidade?
4. Troque `DECAY` de 0.99 para 0.95 e rode `npm run esquecer -- 90`. O que muda? Qual valor faz sentido para um assistente pessoal? E para um agente de suporte?
5. Troque `relevance` por embeddings (o `embed` da lição 4 do AI Engineer). "jantar" passa a achar "restaurante"?
6. Peça "esquece tudo sobre mim". O que o código apaga? E o que fica em `history`? Isso cumpre um pedido de exclusão da LGPD?

## Resumo

- **Memória = o que o código coloca no prompt.** O modelo não lembra de nada sozinho.
- **Curto prazo** é o histórico da sessão; comprima o começo quando crescer.
- **Episódica** (o que aconteceu) cresce e é **recuperada**. **Semântica** (o que é verdade) é pequena, vai **inteira** e é **atualizada no lugar**.
- **Recuperação = recência + importância + relevância**, e acessar renova a recência.
- **Consolidar** compara com o que já existe e decide adicionar/atualizar/remover. Sem isso, fatos contraditórios convivem.
- **Esquecer** por pedido, por sensibilidade (prazo) e por envelhecimento. Menos memória = menos custo, menos confusão, menos vazamento.
