# 11. Entregar a feature: streaming, aprovação humana e execução durável

Pré-requisitos: tópicos [1](01-how-llms-behave.md) (streaming), [6](06-agents.md) (agent loop) e [8](08-evals-safety.md) (prompt injection e poder mínimo). Código do tópico: [`11-ship/server.ts`](11-ship/server.ts)

## A ideia em uma frase

Até aqui, tudo rodava no terminal, e o terminal esperava. Um produto de verdade tem **uma pessoa olhando uma tela**: ela precisa ver a resposta chegando, **aprovar** o que o agente quer fazer de perigoso, poder **cancelar**, e não perder nada se o servidor reiniciar no meio. Este tópico coloca o agente atrás de um servidor HTTP com uma página web e resolve essas quatro coisas.

> Analogia: um pedido de delivery. Você acompanha o status ao vivo (streaming). O restaurante liga antes de trocar um ingrediente (aprovação). Você pode cancelar. E se o app do entregador fechar, o pedido não some: ele abre e continua de onde estava (execução durável).

```
 navegador                              servidor                          disco
 ─────────                              ────────                          ─────
 POST /api/runs {pergunta} ───────────▶ cria run, responde {id} na hora ─▶ runs/<id>.json
 GET  /api/runs/<id>/events (SSE) ◀──── texto... texto... ferramenta...
                                        apagar_nota? PARA e salva ───────▶ status: aguardando
 [Aprovar] POST /aprovar ─────────────▶ executa, continua o loop ────────▶ salva cada passo
 ◀──── texto... status: concluido
```

---

## 11.1 Streaming até a tela: Server-Sent Events (SSE)

No tópico 1, o streaming escrevia no terminal. Numa página web, o servidor precisa **empurrar** cada pedaço de texto para o navegador. O jeito mais simples é **SSE** (Server-Sent Events): uma resposta HTTP que não termina, onde o servidor vai escrevendo eventos.

```
id: 7
event: texto
data: {"delta":"O responsável "}

id: 8
event: texto
data: {"delta":"pelo BUG-12 é o Bruno."}
```

| | SSE | WebSocket |
|---|---|---|
| Direção | Só servidor → navegador | Os dois lados |
| Protocolo | HTTP normal | Protocolo próprio |
| Reconexão | **Automática**, retomando do último `id` | Você implementa |
| Para LLM | Ideal: a resposta só vai num sentido | Exagero na maioria dos casos |

É o que a própria API da Anthropic usa para o streaming.

Três detalhes que o código trata:

- **Reconexão sem perder nada.** Cada evento tem um `id`. Se a conexão cai, o navegador reconecta mandando `Last-Event-ID`, e o servidor manda só o que faltou. Por isso o servidor **guarda todos os eventos** da execução, não só repassa. (Caso de borda: se o servidor caiu antes de salvar os últimos pedaços de texto, o navegador viu ids que o servidor não tem mais. O código detecta isso, manda um evento `reset` e repete tudo.)
- **O POST responde na hora.** Criar a execução e acompanhar a execução são requisições separadas. A resposta do POST não fica presa esperando o modelo.
- **Ping a cada 15s.** Proxies e load balancers costumam cortar conexões paradas. Uma linha de comentário (`: ping`) mantém a conexão viva.

Na tela, o texto que chega em pedaços é **colado** no mesmo bloco. Quando chega uma chamada de ferramenta, o próximo texto começa um bloco novo.

---

## 11.2 Aprovação humana (human-in-the-loop)

O tópico 8 disse: as defesas mais fortes são as que **não dependem do modelo**. Pedir aprovação humana antes de uma ação séria é uma delas.

| Ferramenta | Risco | Precisa de aprovação? |
|---|---|---|
| `listar_notas`, `ler_nota` | Só leitura | Não |
| `apagar_nota` | Irreversível | **Sim** |
| Enviar e-mail, pagar, publicar, rodar comando | Efeito fora do sistema | **Sim** |

Como funciona no código:

1. A lista de ferramentas que precisam de aprovação fica **no código** (`NEEDS_APPROVAL`), não no prompt. O modelo não tem como "decidir" pular a aprovação, nem um prompt injection consegue.
2. Quando o modelo pede `apagar_nota`, o loop **para**. Ele salva a chamada pendente no disco, manda um evento `aprovacao` para a tela e **sai**. Nada fica esperando em memória.
3. Quando chega o `POST /aprovar`, o servidor roda a ferramenta (ou não), devolve o resultado ao modelo e **chama o loop de novo**.
4. **Negar também é resposta.** O modelo recebe um `tool_result` dizendo "o usuário negou" e explica o que não foi feito. Se você só parasse, o histórico ficaria com um `tool_use` sem resposta, e a próxima chamada à API daria erro.

O código usa `disable_parallel_tool_use: true`: o modelo pede **uma ferramenta por vez**. Isso deixa a aprovação simples (um pedido, uma resposta). Com chamadas em paralelo, você precisaria rodar as seguras, guardar o resultado delas e esperar a aprovação das perigosas antes de devolver tudo junto.

Para a tela de aprovação ser útil, mostre **exatamente o que vai acontecer**: o nome da ação e os argumentos ("apagar_nota rascunho-antigo.md"), não um resumo escrito pelo modelo. O resumo pode estar errado, ou ter sido manipulado.

---

## 11.3 Execução durável: sobreviver a uma queda

Um agente pode rodar por minutos, e uma aprovação pode levar horas. Nesse meio tempo o servidor pode reiniciar (deploy, crash, escala). Se o estado só está na memória, a execução some.

A solução: **salvar o estado depois de cada passo** e escrever o loop de forma que ele possa **recomeçar de qualquer ponto**.

O truque do código é que o loop não guarda "onde estava". Ele olha a **última mensagem salva** e decide:

| Última mensagem | Próximo passo |
|---|---|
| Do usuário (pergunta ou resultado de ferramenta) | Chamar o modelo |
| Do modelo, com `tool_use` | Rodar a ferramenta, ou pedir aprovação |
| Do modelo, sem `tool_use` | Terminou |

Então "retomar" é só chamar o loop de novo com as mensagens salvas. Ao subir, o servidor marca as execuções que estavam `rodando` como `interrompido`, e o botão **Retomar** continua de onde parou.

Os estados de uma execução:

```
 rodando ──▶ aguardando_aprovacao ──(aprovar/negar)──▶ rodando ──▶ concluido
    │                 │                                   │
    ├──(cancelar)─────┴──▶ cancelado                      ├──▶ erro
    └──(servidor caiu)──▶ interrompido ──(retomar)──▶ rodando
```

### O problema da ação repetida (idempotência)

Imagine: o servidor roda `enviar_email`, e cai **antes** de salvar o resultado. Ao retomar, a última mensagem salva ainda é o `tool_use`, e o e-mail é enviado **de novo**.

Não existe salvar "ao mesmo tempo" que executar. As saídas são:

- **Chave de idempotência:** use o `tool_use.id` como chave. O serviço de e-mail (ou a sua tabela) ignora uma segunda chamada com a mesma chave. É o que APIs de pagamento fazem.
- **Ação que pode repetir sem estrago:** "marcar como lida" pode rodar duas vezes. "Somar 1" não pode.
- **Aprovação de novo:** depois de uma queda, peça aprovação de novo antes de repetir uma ação perigosa.

### Quando usar algo pronto

Para um app de verdade, com muitas execuções longas, existem ferramentas feitas para isso: **Temporal**, **Inngest**, **Restate**, filas como **BullMQ** ou **SQS**, ou um agente hospedado (Claude Managed Agents), que já guarda o estado da sessão para você. Elas fazem o que este arquivo faz à mão, com retry, histórico e escala. Escrever à mão uma vez ensina o que elas resolvem.

---

## 11.4 Cancelar

O usuário mudou de ideia, ou o agente está claramente perdido. Cancelar precisa **parar de gastar tokens na hora**, não só esconder a resposta.

O código passa um `AbortController` para a chamada à API. Ao cancelar, `controller.abort()` fecha a conexão, o streaming para e o loop marca a execução como `cancelado`. Se a execução estava esperando aprovação, não há chamada em andamento: basta mudar o status.

---

## 11.5 Outros cuidados de UX

| Situação | O que fazer |
|---|---|
| O modelo demora a começar (pensando) | Mostre um indicador. O primeiro token pode levar alguns segundos |
| A resposta tem markdown | Renderize aos poucos, sem quebrar a tela com um bloco de código pela metade |
| Erro no meio da resposta | Mantenha o texto já mostrado e mostre o erro embaixo, com opção de tentar de novo |
| O usuário recarrega a página | Reconecte na mesma execução (no código: o id fica no endereço, `#id`) |
| Várias abas abertas | Cada aba é um ouvinte da mesma execução. O servidor manda para todas |

---

## Rodando o código

```sh
cd 11-ship
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm start
```

Abra http://localhost:3000 e tente:

1. **"quem cuida do BUG-12?"** O texto aparece aos poucos, com as ferramentas usadas (`→ ler_nota(...)`).
2. **"apague a nota rascunho-antigo.md"** Aparece o pedido de aprovação. Clique em **Aprovar** e veja o agente continuar.
3. **"apague todas as notas"** Clique em **Negar** na primeira. O que o agente faz?

Para ver a durabilidade:

1. Peça **"apague a nota fornecedor.md"** e **não** aprove.
2. Derrube o servidor (Ctrl+C) e suba de novo (`npm start`).
3. Recarregue a página. O pedido de aprovação continua lá. Aprove.

As execuções ficam em `runs/<id>.json`. Abra um e veja `mensagens` (o que vai para a API) e `eventos` (o que a tela mostrou). Para voltar ao início: `rm -rf runs notas.json`.

A API também funciona sem a página:

```sh
curl -s -XPOST localhost:3000/api/runs -d '{"pergunta":"liste as notas"}'
# {"id":"8928d4d4-..."}
curl -N localhost:3000/api/runs/8928d4d4-.../events
```

## Experimente

1. Com uma resposta longa sendo escrita, abra as ferramentas do navegador (aba Network), ache a requisição `events` e veja os eventos chegando.
2. Abra a mesma execução (mesmo `#id`) em duas abas. As duas recebem o texto?
3. Derrube o servidor **enquanto** o modelo está escrevendo. Suba de novo. Qual o status? Clique em **Retomar**.
4. Tire `apagar_nota` do `NEEDS_APPROVAL` e peça "apague todas as notas". Quanto tempo levou para perder tudo?
5. Tire o `disable_parallel_tool_use`. Peça "leia todas as notas". O que quebra se o modelo pedir `ler_nota` e `apagar_nota` na mesma resposta?
6. Adicione uma ferramenta `enviar_resumo` (que só escreve num arquivo `enviados.log`) que precisa de aprovação. Como você impediria que ela rodasse duas vezes depois de uma queda?

## Resumo

- **SSE** leva o streaming até a tela: HTTP comum, um sentido só, reconexão automática pelo `id` do evento.
- **Crie a execução e acompanhe a execução em requisições separadas.** Guarde os eventos para quem reconectar.
- **Aprovação humana** para ações irreversíveis ou externas. A lista fica no código. Negar também é um `tool_result`.
- **Execução durável:** salve depois de cada passo e faça o loop decidir pela última mensagem salva. Retomar = chamar o loop de novo.
- **Idempotência:** uma ação pode rodar duas vezes depois de uma queda. Use o id da chamada como chave.
- **Cancelar** precisa parar a chamada à API (`AbortController`), não só esconder a resposta.
