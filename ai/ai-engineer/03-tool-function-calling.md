# 3. Ferramentas: deixando o modelo "fazer coisas"

Pré-requisitos: [tópico 1](01-how-llms-behave.md) e [tópico 2](02-prompting-structured-output.md). Código do tópico: [`03-tools/tools.ts`](03-tools/tools.ts)

## A ideia em uma frase

O modelo só sabe escrever texto. Ele não acessa banco de dados, internet nem arquivos. Mas ele pode **pedir** para o seu programa fazer isso por ele.

> Analogia: o modelo é um gerente que não sai da sala. Ele escreve um bilhete ("busque o pedido 1001"), você vai lá, busca e entrega a resposta. Aí ele continua o trabalho.

```
pergunta → modelo → "quero chamar buscar_pedido(1001)" → SEU código executa
                                                                │
          resposta final ← modelo ← resultado do pedido ←───────┘
```

**Importante:** quem executa é sempre o seu código. O modelo só pede.

---

## 3.1 Como funciona, passo a passo

1. Você envia a pergunta **e** a lista de ferramentas disponíveis.
2. O modelo responde com um pedido: "chame `buscar_pedido` com `id: 1001`". A resposta vem marcada com `stop_reason: "tool_use"`.
3. Seu código executa a função de verdade.
4. Você envia o resultado de volta (chamado `tool_result`).
5. O modelo lê o resultado e responde, ou pede outra ferramenta.

Os passos 2 a 5 se repetem até o modelo terminar (`stop_reason: "end_turn"`).

---

## 3.2 Como descrever uma ferramenta

O modelo **não vê o código** da sua função. Ele só vê três coisas:

```ts
{
  name: "buscar_pedido",                     // o nome
  description: "Busca um pedido pelo número...", // o que faz e QUANDO usar
  input_schema: { id: "string" },            // o que precisa receber
}
```

A **descrição é a parte mais importante.** É com ela que o modelo decide se e quando usar a ferramenta. Uma boa descrição diz:

1. **O que faz.** "Busca um pedido da loja pelo número."
2. **Quando usar.** "Use quando o usuário perguntar sobre um pedido."
3. **Quando não usar.** "Não chute o status, sempre busque."
4. **O que devolve e os limites.** "Devolve status, valor e previsão de entrega."

Compare:
- Ruim: `"Busca pedidos."`
- Bom: `"Busca um pedido pelo número e devolve status, valor e previsão. Use sempre que o usuário perguntar sobre um pedido; não chute."`

### Dicas

- **Poucas ferramentas e poucos parâmetros.** Cada opção a mais é uma chance a mais de erro.
- **Dê o mínimo de poder necessário.** Uma ferramenta que só lê é muito mais segura que uma que pode apagar coisas.
- **Ações perigosas** (apagar, pagar, enviar e-mail) devem pedir confirmação de uma pessoa antes.

---

## 3.3 Regras para o ciclo funcionar

1. **Todo pedido precisa de uma resposta.** Se o modelo pediu 2 ferramentas, devolva 2 resultados, na mesma mensagem. Faltou um = erro.
2. **Erro é resposta, não travamento.** Se o pedido 9999 não existe, não deixe o programa quebrar. Devolva um resultado marcado como erro (`is_error: true`) com uma dica: *"Pedido 9999 não existe. Pedidos válidos têm 4 dígitos."* O modelo lê e se ajusta.
3. **Não confie cegamente no que entra e sai.** O pedido vem do modelo, e o modelo pode ter sido enganado por um texto malicioso. Valide os dados e limite o que a ferramenta pode acessar.
4. **Coloque um limite de rodadas.** Sem limite, um modelo confuso pode ficar chamando ferramentas para sempre (e você paga cada vez).
5. **Guarde a resposta inteira do modelo** no histórico, não só o texto.

### Custo

Uma pergunta que usa duas ferramentas vira **três** chamadas à API, e cada uma reenvia tudo de novo (lembra do tópico 1?). Resultados grandes, como um arquivo inteiro, ficam no histórico e encarecem todas as chamadas seguintes.

---

## 3.4 Dois tipos de ferramenta

| | Suas ferramentas | Ferramentas do provedor |
|---|---|---|
| Quem executa | Seu código | A Anthropic, nos servidores dela |
| Exemplos | Buscar pedido, ler arquivo, consultar seu banco | Busca na web, executar código |
| Esforço | Você escreve a função | Só liga, não escreve nada |

---

## Rodando o código

```sh
cd 03-tools
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run ask -- "qual o status do pedido 1001?"
npm run ask -- "compare os pedidos 1001 e 1002"   # duas chamadas ao mesmo tempo
npm run ask -- "onde está o pedido 9999?"         # erro devolvido ao modelo
npm run ask -- "quanto é 17 x 23?"                # não precisa de ferramenta
```

A saída mostra cada rodada e cada chamada:

```
rodada 1: stop=tool_use | in 650 | out 60
  → buscar_pedido({"id":"1001"})
rodada 2: stop=end_turn | in 750 | out 40

O pedido 1001 foi enviado e chega em 14/11.
```

## Experimente

1. Pergunte sobre o pedido 9999 e veja como o modelo reage ao erro.
2. Troque a descrição da ferramenta por `"Busca pedidos."`. Ele ainda usa direito?
3. Pergunte algo sem relação ("quanto é 17 x 23?"). Ele chama a ferramenta?

## Resumo

- O modelo **pede**, seu código **executa**.
- A **descrição** decide quando o modelo usa a ferramenta.
- **Todo pedido recebe uma resposta**, e erros viram resposta com dica.
- **Limite as rodadas** e dê à ferramenta o **mínimo de poder**.
