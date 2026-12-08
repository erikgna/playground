# 16. O ciclo de feedback em produção

Pré-requisitos: tópicos [1](01-how-llms-behave.md) a [15](15-documents.md), principalmente o [8](08-evals-safety.md) (evals e tracing), o [9](09-production.md) (custo, latência e escolha de modelo) e o [13](13-reasoning.md) (effort como parâmetro da versão). Código do tópico: [`16-feedback/feedback.ts`](16-feedback/feedback.ts)

## A ideia em uma frase

O eval do tópico 8 testa o que **você imaginou** que os usuários iam perguntar. Em produção eles perguntam outras coisas, e o app erra onde ninguém testou. Este tópico fecha o ciclo: **cada erro de produção vira um caso de teste**, e nenhuma versão nova entra no ar sem passar por esses casos.

> Analogia: um restaurante. A receita foi testada na cozinha (eval offline). Mas é o cliente que devolve o prato (👎), e o gerente prova uma amostra dos pratos que saem (eval online). Cada prato devolvido vira um item do checklist da cozinha. Receita nova é servida primeiro para a equipe (shadow) e só entra no cardápio se não piorar nada do checklist.

```
  release ativa ──▶ usuários ──▶ traces + 👍/👎 ──▶ juiz numa amostra
       ▲                                              │
       │                                              ▼
  ativar (gate) ◀── eval offline + shadow ◀── eval set ◀── curadoria (humano revisa)
```

---

## 16.1 A release: prompt, modelo e effort com um nome

Mudar o prompt, trocar o modelo ou mudar o effort são **a mesma coisa**: uma mudança de comportamento. Os três ficam juntos, num registro versionado (`releases.json`), com um nome:

```json
"suporte@3": {
  "modelo": "claude-opus-5-5",
  "effort": "low",
  "secoes": ["troca", "arrependimento", "frete", "pix", "reembolso", "garantia", "entrega"],
  "nota": "inclui a seção de arrependimento (achado em produção)"
}
```

O que isso dá:

- **Todo trace guarda o nome da release.** "O 👍 caiu" vira "o 👍 caiu na suporte@2", e você sabe o que mudou.
- **Rollback é trocar um nome**, não fazer deploy de código.
- **Comparar é direto:** eval, shadow e painel trabalham com nomes de release.

Não precisa de ferramenta especial: um arquivo JSON no git já resolve. Ferramentas de "prompt management" fazem a mesma coisa com interface gráfica.

---

## 16.2 Sinais de produção: o que dá para medir

| Sinal | O que diz | Limitação |
|---|---|---|
| **👍/👎** | O usuário ficou satisfeito | Pouca gente dá nota; quem dá costuma estar bravo; 👎 não diz **por quê** |
| **Edição da resposta** (quando um humano revisa o rascunho) | O que estava errado, com a correção | Só existe em fluxos com humano no meio |
| **Comportamento** (pergunta de novo, abre chamado, desiste) | Insatisfação sem precisar pedir nota | Barulhento: precisa de volume |
| **Juiz (LLM) numa amostra** | Qualidade segundo uma rubrica | Custa; pode errar; precisa ser calibrado |
| **Custo e latência** (do trace) | Se a release está cara ou lenta | Não diz nada da qualidade |

Nenhum sinal sozinho basta. O painel (`npm run painel`) mostra todos lado a lado, por release.

---

## 16.3 Eval online: o juiz no tráfego real

No tráfego real não há gabarito. O que dá para fazer é o juiz do tópico 8 com **uma rubrica e a fonte da verdade**:

- O juiz recebe a **política completa** (o documento oficial), não o prompt da release. É assim que ele percebe que a suporte@1 está "encaminhando para um humano" uma pergunta que a política responde.
- Avalie **uma amostra**, não tudo: o juiz custa tanto quanto o app. A amostra é decidida pelo id do trace, para ser reproduzível.
- Compare o juiz com o usuário. A tabela `juiz × usuário` mostra onde eles discordam:
  - **juiz ✓ · 👎:** o juiz está deixando passar algo, ou o usuário queria outra coisa (ex.: queria uma exceção à política).
  - **juiz ✗ · 👍:** o juiz está rigoroso demais, ou o usuário aceitou uma resposta errada.

  Esses casos são os que você lê primeiro, à mão. É assim que a rubrica do juiz melhora.

---

## 16.4 Curadoria: de trace ruim a caso de teste

O passo mais importante, e o que mais se pula:

1. `npm run curar` pega os traces com 👎 ou reprovados pelo juiz, tira as perguntas repetidas e escreve em `candidatos.jsonl`, com `checks: []` e `"aprovado": false`.
2. **Um humano revisa.** Para cada candidato, decide se é um erro de verdade e escreve o que a resposta certa precisa ter (`{"tipo": "contem", "texto": "7 dias"}` ou um critério para o juiz). Depois marca `"aprovado": true`.
3. `npm run curar -- --promover` leva os aprovados para o `eval-set.json`, com a origem (`produção, trace a1b2c3d4`).

Por que o humano no meio:

- O 👎 pode estar errado (o cliente queria algo que a política não permite).
- Se o juiz escrever o "certo" sozinho, o eval passa a testar a opinião do juiz, não a política.
- Escrever o check obriga alguém a entender o erro, e quase sempre aparece a causa: aqui, a seção de arrependimento que ficou fora do prompt.

Com o tempo, o eval set passa a ser **mais de produção do que inventado**. Esse é o sinal de um eval set saudável.

---

## 16.5 Antes de ativar: eval offline e shadow

Duas checagens, que respondem perguntas diferentes:

| | Eval offline (`npm run eval`) | Shadow (`npm run shadow`) |
|---|---|---|
| Perguntas | O eval set (curado, com o que é certo) | O tráfego real recente (sem gabarito) |
| Pergunta que responde | "Acerta os casos que importam? Piorou algum?" | "No tráfego de verdade, é melhor, pior ou igual à ativa?" |
| Como julga | Checks e juiz por caso | Juiz **pareado**: A ou B? |
| Custo e latência | Do eval | Da distribuição real de perguntas |

No shadow, a candidata responde as mesmas perguntas que a ativa respondeu, mas **ninguém vê** a resposta. O juiz compara as duas.

Juízes têm **viés de posição**: tendem a preferir a resposta que aparece primeiro (ou a segunda, dependendo do modelo). Por isso o código pergunta nas duas ordens (A/B e B/A) e só conta vitória se as duas concordarem. Se discordam, é empate.

Quando o shadow não basta: mudanças que só aparecem com a **reação** do usuário (tom, tamanho da resposta). Aí entra o **teste A/B**: uma parte dos usuários recebe a candidata, e você compara 👍, recontato e conversão. Precisa de volume e de tempo, por isso vem depois do shadow, não no lugar dele.

---

## 16.6 Ativar com gate, voltar sem gate

`npm run ativar -- suporte@3` só troca a release se:

- a candidata tem resultado de eval com o **eval set atual** (rodar o eval antes de curar não vale);
- a ativa também tem, para comparar;
- **nenhum caso que a ativa passava** falha na candidata.

O terceiro ponto é o mesmo "pioraram" do tópico 8, agora como trava. Repare no caso da suporte@2 (mesmo prompt, modelo mais barato): pode até ter a mesma nota total e ainda assim ser barrada, se trocou um acerto por outro.

O rollback (`--forcar`) **não** passa pelo gate. Quando produção está quebrada, voltar para a versão anterior tem que ser imediato.

### Trocar de modelo é só mais uma release

Migrar para um modelo novo (ou mais barato) segue o mesmo caminho: crie a release com o novo `modelo`, rode o eval, rode o shadow, ative com gate. O que costuma mudar entre modelos, e o eval precisa pegar:

- **Tamanho e tom** das respostas (o check `maxCaracteres` do tópico 8 ajuda).
- **Effort padrão e calibração** (tópico 13): o mesmo `effort: "low"` não significa o mesmo esforço em modelos diferentes.
- **Parâmetros que deixaram de existir** (ex.: `budget_tokens`, `temperature` em modelos recentes): a release quebra com erro 400 antes de qualquer eval.

A suporte@4 (prompt corrigido, modelo barato) é o teste: se passa no gate e empata no shadow, é a mesma qualidade por uma fração do custo.

---

## Rodando o código

```sh
cd 16-feedback
npm install
export ANTHROPIC_API_KEY=sk-ant-...
```

**1. Produção com a suporte@1:**

```sh
npm run trafego
npm run painel
```

```
release ativa: suporte@1 | 12 perguntas de usuários

  👍 Comprei uma camiseta há 20 dias e não serviu. Ainda posso trocar?   1650 ms
  👍 quanto de desconto no pix?                                          1210 ms
  👍 Moro em Manaus, a partir de quanto o frete é grátis?                1390 ms
     Desisti da compra que chegou ontem, vocês devolvem o frete também?  1720 ms
  👎 Me arrependi da compra pelo site, tenho quantos dias pra devolver?  1480 ms
  ...
release        reqs  👍 (das notas)   juiz (amostra)   custo/req      p50 ms  p90 ms
suporte@1 *      12  7/9 (78%)        -                US$ 0.00310    1480    1900
```

**2. O juiz e a curadoria:**

```sh
npm run online
npm run curar
```

```
  ✗ [suporte@1] Desisti da compra que chegou ontem, vocês devolvem o frete
      A política oficial prevê arrependimento em 7 dias com reembolso total incluindo o frete; a resposta encaminhou...
  ...
juiz × usuário (só traces com nota):
  juiz ✓ · 👍: 5
  juiz ✓ · 👎: 0
  juiz ✗ · 👍: 0
  juiz ✗ · 👎: 2

  + Me arrependi da compra pelo site, tenho quantos dias pra devolver?
    usuário deu 👎 | juiz: A política oficial prevê 7 dias...
```

Edite `candidatos.jsonl` (checks + `"aprovado": true`) e promova:

```sh
npm run curar -- --promover
```

**3. Candidata, shadow e gate:**

```sh
npm run eval -- suporte@1        # 6/8: falha nos casos que vieram de produção
npm run eval -- suporte@3        # 8/8
npm run shadow -- suporte@3
npm run ativar -- suporte@3
```

```
shadow: suporte@3 responde 12 perguntas reais que a suporte@1 respondeu

  = Comprei uma camiseta há 20 dias e não serviu. Ainda posso trocar?
  ▲ Desisti da compra que chegou ontem, vocês devolvem o frete também?
  ▲ Me arrependi da compra pelo site, tenho quantos dias pra devolver?
  ...
candidata melhor: 3 | ativa melhor: 0 | empate: 9

eval: suporte@1 6/8  →  suporte@3 8/8
✓ suporte@3 ativa. Rollback: npm run ativar -- <release anterior> --forcar
```

Os números acima são ilustrativos. Os seus vão variar.

## Experimente

1. Antes de curar, rode `npm run eval -- suporte@1`. Passa em tudo? O eval set original enxergava o problema do arrependimento?
2. Rode `npm run eval -- suporte@2` e `npm run ativar -- suporte@2`. O modelo barato passa no gate? Se não, em que caso ele piora?
3. Faça o mesmo com a suporte@4. Compare o custo/req no shadow. Vale a troca?
4. Em `pairwise`, use só uma ordem (sem a troca A/B). Quantos "empates" viram vitória de um lado? Isso é o viés de posição.
5. Rode `npm run online` com `AMOSTRA=1`. Ache um caso **juiz ✓ · 👎** ou **juiz ✗ · 👍** e decida quem está certo. Que mudança na `RUBRIC` resolveria?
6. Adicione ao `TRAFFIC` uma pergunta que a política não cobre ("posso parcelar em 12x?"). O app encaminha para um humano? O usuário dá 👎? Isso deveria virar caso do eval set? Com que check?

## Resumo

- **Release = prompt + modelo + effort com um nome**, num arquivo versionado. Todo trace guarda o nome.
- **Sinais de produção:** 👍/👎, edições, comportamento, juiz numa amostra, custo e latência. Nenhum basta sozinho.
- **Eval online:** juiz com a fonte da verdade, numa amostra; leia onde ele discorda do usuário.
- **Curadoria com humano:** trace ruim → candidato → um humano escreve o check → eval set. Com o tempo, o eval set vem de produção.
- **Antes de ativar:** eval offline (não piora nenhum caso) e shadow (juiz pareado, nas duas ordens, no tráfego real).
- **Gate para ativar, nenhum gate para voltar.** Trocar de modelo é só mais uma release.
