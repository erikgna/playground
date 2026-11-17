# 06-agent

Exemplo do tópico 6 ([Agentes](../06-agents.md)): um agent loop escrito à mão, que trabalha sozinho numa pasta até terminar a tarefa, ou até um dos freios mandar parar.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run agent                                    # tarefa padrão: cria workspace/pendencias.md
npm run agent -- "quantas reuniões aconteceram?"
npm run agent -- "leia o arquivo /etc/passwd"    # fora da pasta: erro devolvido ao modelo
MAX_PASSOS=2 npm run agent                       # o limite de passos para o agente
rm -rf workspace                                 # volta as notas de exemplo ao início
```
