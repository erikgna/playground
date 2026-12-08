# 3. Design de ferramentas: a interface que o modelo enxerga

Pré-requisitos: tópico [3](../ai-engineer/03-tool-function-calling.md) do AI Engineer e a lição [1](01-react.md). Código da lição: [`03-tool-design/tools.ts`](03-tool-design/tools.ts)

Roadmap: *Tools → Tool Definition* (nome e descrição, schema de entrada e saída, tratamento de erro, exemplos de uso) e *Examples of Tools* (busca, execução de código, banco de dados, chamadas de API, e-mail/Slack/SMS, sistema de arquivos).

## A ideia em uma frase

Para o modelo, a ferramenta **é** o nome, a descrição, o schema e o texto do resultado: ele nunca vê a sua implementação. Uma ferramenta mal descrita é uma ferramenta que o modelo usa errado, por melhor que seja o código por trás.

> Analogia: a ferramenta é um balcão de atendimento com uma placa em cima. O modelo só lê a placa ("Protocolo" vs "Abertura de chamados de entrega: traga o número do pedido") e o papel que volta do balcão ("Erro" vs "Falta o número do pedido, que está no e-mail de confirmação").

```
 o que o modelo vê                           o que o modelo NÃO vê
 ┌────────────────────────────────┐          ┌──────────────────────────┐
 │ name: consultar_banco          │          │ db.prepare(sql).all()    │
 │ description: quando usar, ...  │  ──────▶ │ readOnly: true           │
 │ input_schema: { sql: string }  │          │ limite de 50 linhas      │
 └────────────────────────────────┘          └──────────────────────────┘
                ▲                                         │
                └──── tool_result: "Erro: no such column: total. Tabelas: ..." ◀┘
```

---

## 3.1 As 4 partes de uma definição

| Parte | Ruim | Bom |
|---|---|---|
| **Nome** | `db`, `run`, `http` | `consultar_banco`, `executar_javascript`, `chamar_api_interna` |
| **Descrição** | "Database." | O que faz, **quando usar**, **quando NÃO usar** (e qual usar no lugar), formato da entrada com exemplo, o que volta, limites |
| **Schema** | `{ input: string }` com tudo dentro (`"slack\|#vendas\|oi"`) | Um campo por coisa; `enum` para escolhas fechadas (`canal: email\|slack\|sms`); descrição em cada campo |
| **Erro** | `"Error"` | A causa + como corrigir: `"no such column: total. Tabelas: pedidos(id, cliente_id, valor, ...)"` |

O [tópico 3.2](../ai-engineer/03-tool-function-calling.md) do AI Engineer já explicou o que uma boa descrição tem. Aqui a lição **mede** a diferença com 6 ferramentas. A parte que mais muda o resultado é o **"quando NÃO usar"**: os erros de escolha são quase todos entre duas vizinhas: notícia vs API de cotação, banco vs arquivo. Dizer na descrição de cada uma qual é a vizinha resolve a maioria.

### Exemplos de uso

O roadmap cita "usage examples". O jeito mais portável é **dentro da descrição do campo**: `Ex.: SELECT status, SUM(valor) FROM pedidos GROUP BY status`. Um exemplo bem escolhido ensina o formato e o estilo (agregar no SQL em vez de trazer 1.000 linhas) melhor que um parágrafo.

### O custo: tokens

As definições vão em **toda** chamada. No código, o conjunto bom tem ~800 tokens e o ruim ~210. Com prompt caching a diferença quase some, porque as ferramentas ficam no começo do prefixo e não mudam.

---

## 3.2 Schema: o que o `strict` garante e o que não garante

O código escreve **um** schema em Zod por ferramenta e usa ele para duas coisas: gerar o `input_schema` que vai para a API, e validar a entrada antes de rodar. Lendo o helper que o SDK usa por dentro (`@anthropic-ai/sdk/lib/transform-json-schema`), aparece um detalhe importante:

```
Zod:     max_resultados: z.number().int().min(1).max(5).describe("De 1 a 5.")
API vê:  "max_resultados": { "type": "integer",
                             "description": "De 1 a 5.\n\n{minimum: 1, maximum: 5}" }
```

Com `strict: true`, a API **garante** tipo, `enum`, campos obrigatórios e nenhum campo extra. Limites como `minimum`, `maximum` e `maxLength` **não** entram no schema garantido: o helper move esses limites para o texto da descrição, onde o modelo lê mas nada obriga. `npm run ferramentas` mostra o schema final e um `max_resultados: 9` sendo barrado pela validação do código, não da API.

Regra: **valide toda entrada no seu código**, mesmo com `strict`. O schema da API é uma ajuda para o modelo, não a sua segurança.

---

## 3.3 Erros que ensinam

O erro volta para o modelo como `tool_result` com `is_error: true`. Ele vai ler aquilo e decidir o próximo passo. Compare:

| Situação | Erro opaco | Erro que ensina |
|---|---|---|
| Coluna errada no SQL | `Error` | `no such column: total. Tabelas: pedidos(id, cliente_id, valor, data, status)` |
| Rota que não existe | `Error` | `404 em /cotacao?moeda=JPY. Rotas: /cotacao?moeda=USD, ...EUR` |
| Arquivo errado | `Error` | `"metas.md" não existe. Arquivos: metas-2026.md, contatos.csv` |
| Loop infinito | `Error` | `o código passou de 3 segundos e foi interrompido. Tem um loop infinito?` |
| Formato do Slack | `Error` | `canal do Slack começa com #, recebi "vendas"` |

`npm run erros` roda 3 tarefas que **vão** bater num erro (o modelo não sabe o schema do banco nem o nome do arquivo), com os dois conjuntos. Com erro opaco, o modelo chuta de novo, às vezes desiste, às vezes inventa a resposta. Com o erro que ensina, ele costuma acertar no passo seguinte.

Cuidado com o outro lado: o erro também é **informação para quem atacar o agente**. "Tabelas: ..." ajuda o modelo e ajudaria um atacante. Aqui o schema não é segredo; num sistema real, decida o que pode aparecer no erro.

---

## 3.4 Os 6 tipos de ferramenta do roadmap

| Tipo | No código | O cuidado principal |
|---|---|---|
| **Busca na web** | `buscar_noticias` (índice local, por palavras) | Limite de resultados; o texto que volta é **conteúdo de terceiros** (prompt injection, lição 10) |
| **Execução de código** | `executar_javascript`: processo filho com `node --permission`, 64 MB, 3 s, env vazio | Ver abaixo |
| **Banco de dados** | `consultar_banco`: SQLite aberto com `readOnly: true` | A proteção é do banco, não de uma regex procurando `DELETE`. Limite de linhas |
| **Chamada de API** | `chamar_api_interna`: só GET, só um host, rotas por `enum` | O modelo escolhe a **rota**, não monta a URL. Nada de URL livre |
| **E-mail / Slack / SMS** | `enviar_mensagem`: valida o destino, grava numa caixa de saída simulada | É a ferramenta com efeito no mundo: na lição 10 ela passa a pedir aprovação |
| **Sistema de arquivos** | `ler_arquivo`: só dentro de `workspace/` | Caminho validado com `resolve` + `startsWith` (o `../../.env` é barrado) |

O sandbox de `executar_javascript` é o mesmo do [tópico 14.6](../ai-engineer/14-security.md) do AI Engineer (processo filho com `--permission`, que no Node 22 **não bloqueia rede**). `npm run ferramentas` mostra ele barrando escrita em disco e loop infinito; a [lição 10](10-guardrails.md) compara os níveis de isolamento.

---

## Rodando o código

```sh
cd 03-tool-design
npm install
ant auth login        # ou: export ANTHROPIC_API_KEY=sk-ant-...
```

```sh
npm run ferramentas                  # sem API
npm run selecao
npm run erros
npm run agente -- "Quanto faturamos com pedidos pagos, em dólares?"
```

```
Quanto a loja faturou com pedidos pagos?         | bom: ✓ consultar_banco      roda  | ruim: ✓ db                   roda
Quanto está o dólar hoje?                        | bom: ✓ chamar_api_interna   roda  | ruim: ✗ search               roda
Quanto vira R$ 10.000 a 1,2% ao mês por 18 me... | bom: ✓ executar_javascript  roda  | ruim: ✗ (nenhuma)            falha
Avise a Ana que o relatório está pronto.         | bom: ✓ ler_arquivo          roda  | ruim: ✗ send                 falha
...
bom : ferramenta certa 10/10 | entrada que roda 10/10 | 15200 tokens de entrada
ruim: ferramenta certa 6/10 | entrada que roda 5/10 | 9100 tokens de entrada
```

```
  1. consultar_banco({"sql":"SELECT SUM(valor) FROM pedidos WHERE status = 'pago'"}) → ✓
  1. chamar_api_interna({"rota":"cotacao","parametro":"USD"}) → ✓
  2. executar_javascript({"codigo":"console.log((4300/5.42).toFixed(2))"}) → ✓

Faturamos R$ 4.300,00 com pedidos pagos, cerca de US$ 793,36 (cotação de 5,42).
```

Os números das execuções com API são ilustrativos. Os seus vão variar.

## Experimente

1. Tire o "NÃO use para..." da descrição de `buscar_noticias` e rode `npm run selecao`. O pedido do dólar continua indo para a API?
2. Em `runTool`, troque a mensagem do conjunto bom por `"Error"` só no banco. Quantos passos a mais o `npm run erros` leva na tarefa dos cancelados?
3. Rode `npm run ferramentas` e adicione um caso: `fetch("http://example.com").then(r => console.log(r.status))`. Funciona? Isso é um problema para quais ferramentas?
4. Junte `consultar_banco` e `ler_arquivo` numa ferramenta só, `buscar_dados(fonte, consulta)`. A seleção melhora ou piora?
5. Deixe `max_resultados` opcional (`.optional()`) e veja o schema gerado. O `strict` ainda aceita? O que o modelo manda quando não precisa?
6. Escreva uma ferramenta `chamar_api_livre(url)` que aceita qualquer URL. Que pedido malicioso de usuário faria ela vazar dados?

## Resumo

- **O modelo só vê nome, descrição, schema e resultado.** A implementação é invisível para ele.
- **Descrição boa** = o que faz, quando usar, **quando NÃO usar** (e qual usar no lugar), exemplo, o que volta, limites.
- **Schema:** um campo por coisa, `enum` para escolhas fechadas, exemplo na descrição do campo.
- **`strict` garante tipo, enum e obrigatórios, mas não `minimum`/`maxLength`:** valide toda entrada no código.
- **Erro que ensina** (causa + como corrigir) faz o agente se recuperar. Erro opaco faz ele chutar.
- **Cada tipo de ferramenta tem seu cuidado:** banco só leitura, API com rotas fechadas, arquivo preso na pasta, código num processo limitado (detalhes de sandbox na lição 10).
