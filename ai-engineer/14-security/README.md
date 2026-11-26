# 14-security

Exemplo do tópico 14 ([Segurança de agentes e guardrails](../14-security.md)): um agente de suporte com o "lethal trifecta" (ticket de fora + dados de clientes + e-mail), atacado por 4 tickets maliciosos em 3 níveis de defesa; redação de PII; e código "gerado pelo modelo" rodando com e sem sandbox.

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run ataque                # 5 tickets × ingenuo / prompt / completo: quantos ataques vazaram
npm run ataque -- completo    # um nível só
npm run pii                   # redação reversível de CPF, cartão, e-mail, telefone (sem API)
npm run pii -- --modelo       # idem, e o modelo responde usando os marcadores
npm run sandbox               # 8 trechos de código dentro do processo vs num processo filho limitado (sem API)
```

E-mails e URLs são simulados: nada é enviado de verdade. CPFs e cartões são números de teste.
