// 02 - A solucao: pedido e aviso na mesma transacao (outbox).
// Mostra que pode repetir, e que o inbox de quem recebe resolve isso.

import { abrir, resetar, titulo, esvaziar, consumir, pendentes, relay, drenar, um } from './lib.js'

const { db, ch, fechar } = await abrir()

const contagem = async () => {
  const r = await um(db, `SELECT (SELECT count(*) FROM pedidos)::int AS pedidos,
                                 (SELECT count(*) FROM outbox)::int AS eventos`)
  console.log(`  pedidos: ${r.pedidos} | eventos na outbox: ${r.eventos} | pendentes: ${await pendentes(db)}`)
}

titulo('1. pedido e evento na MESMA transacao')
await resetar(db, ch)
await db.query('SELECT criar_pedido(1, 100)')
try {
  await db.query('SELECT criar_pedido(2, -5)')
} catch (e) {
  console.log(`  criar_pedido(2, -5): ${e.message}`)
}
await contagem()
console.log('  -> o pedido 2 nao existe e o evento dele tambem nao. Sem fantasma.')

titulo('2. o relay publica e marca como publicado')
console.log(`  relay publicou ${await relay(db, ch)}`)
await contagem()
const msgs = await esvaziar(ch)
console.log(`  fila: ${msgs.map(m => `${m.tipo}#${m.id}`).join(', ')}`)

titulo('3. relay cai DEPOIS do confirm e ANTES do COMMIT')
await resetar(db, ch)
for (const id of [1, 2, 3]) await db.query('SELECT criar_pedido($1, 100)', [id])
try {
  await relay(db, ch, { antesDoCommit: () => { throw new Error('relay morreu') } })
} catch (e) {
  console.log(`  1a rodada: ${e.message}`)
}
await contagem()
console.log(`  2a rodada publicou ${await drenar(db, ch)}`)
await contagem()
const entregues = await esvaziar(ch)
console.log(`  fila recebeu ${entregues.length} mensagens para 3 eventos: ${entregues.map(m => m.id).join(', ')}`)
console.log('  -> outbox e AT-LEAST-ONCE. Nunca perde, mas pode duplicar.')

titulo('4. consumidor com inbox absorve a duplicata')
console.log(`  consumidor: ${JSON.stringify(await consumir(db, entregues))}`)
const { n } = await um(db, 'SELECT count(*)::int AS n FROM efeitos')
console.log(`  efeitos aplicados: ${n}`)
console.log('  -> outbox (produtor) + inbox (consumidor) = efeito exatamente uma vez')

await fechar()
