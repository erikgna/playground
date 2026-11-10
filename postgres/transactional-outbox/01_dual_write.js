// 01 - O problema: gravar no banco E publicar na fila.
// Mostra 3 jeitos de dar errado: aviso perdido ou aviso fantasma.

import { abrir, resetar, titulo, esvaziar, um, EX } from './lib.js'

const { db, ch, fechar } = await abrir()

const publicar = (tipo, payload) => {
  ch.publish(EX, tipo, Buffer.from(JSON.stringify(payload)), { persistent: true })
  return ch.waitForConfirms()
}

const estado = async () => {
  const { n } = await um(db, 'SELECT count(*)::int AS n FROM pedidos')
  const msgs = await esvaziar(ch)
  console.log(`  pedidos no banco: ${n} | mensagens na fila: ${msgs.length}`)
}

titulo('1. grava no banco, depois publica: o processo cai entre os dois')
await resetar(db, ch)
await db.query('INSERT INTO pedidos (id, valor) VALUES (1, 100)')
console.log('  COMMIT ok, processo morreu antes do publish')
await estado()
console.log('  -> evento PERDIDO: nenhum outro sistema vai saber do pedido 1')

titulo('2. publica primeiro, depois grava: o banco recusa')
await resetar(db, ch)
await publicar('pedido.criado', { pedido: 2, valor: -5 })
try {
  await db.query('INSERT INTO pedidos (id, valor) VALUES (2, -5)')
} catch (e) {
  console.log(`  banco: ${e.message}`)
}
await estado()
console.log('  -> evento FANTASMA: o mundo acredita num pedido 2 que nao existe')

titulo('3. publish dentro do BEGIN, conexao cai antes do COMMIT')
await resetar(db, ch)
const c = await db.connect()
await c.query('BEGIN')
await c.query('INSERT INTO pedidos (id, valor) VALUES (3, 100)')
await publicar('pedido.criado', { pedido: 3, valor: 100 })
await db.query('SELECT pg_terminate_backend($1)', [c.processID])
try {
  await c.query('COMMIT')
} catch (e) {
  console.log(`  COMMIT: ${e.message}`)
}
c.release(true)
await estado()
console.log('  -> o ROLLBACK do banco nao alcanca o broker. Fantasma de novo.')

await fechar()
