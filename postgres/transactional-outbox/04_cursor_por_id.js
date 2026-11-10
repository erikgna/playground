// 04 - Armadilha: buscar "id maior que o ultimo publicado".
// Uma transacao lenta faz um aviso sumir para sempre.
// Parte 2: buscar por "ainda nao publicado" nao perde nada.

import { abrir, resetar, titulo, esvaziar, drenar, um, EX } from './lib.js'

const { db, ch, fechar } = await abrir()

let cursor = 0

const relayPorCursor = async () => {
  const { rows } = await db.query('SELECT id, tipo, payload FROM outbox WHERE id > $1 ORDER BY id', [cursor])
  for (const r of rows) {
    ch.publish(EX, r.tipo, Buffer.from(JSON.stringify(r.payload)), { persistent: true, messageId: String(r.id) })
  }
  await ch.waitForConfirms()
  if (rows.length) cursor = Number(rows.at(-1).id)
  return rows.map(r => r.id)
}

const transacaoLenta = async () => {
  const lenta = await db.connect()
  await lenta.query('BEGIN')
  const { id } = await um(lenta, 'SELECT criar_pedido(1, 100) AS id')
  return { lenta, id }
}

titulo('1. relay com cursor "WHERE id > ultimo_id"')
await resetar(db, ch)
const { lenta, id: idLento } = await transacaoLenta()
console.log(`  T1 (aberta): criar_pedido(1) pegou o id ${idLento} da sequence, ainda sem COMMIT`)
const { id: idRapido } = await um(db, 'SELECT criar_pedido(2, 100) AS id')
console.log(`  T2: criar_pedido(2) pegou o id ${idRapido} e fez COMMIT`)
console.log(`  relay: publicou [${await relayPorCursor()}], cursor agora = ${cursor}`)
await lenta.query('COMMIT')
lenta.release()
console.log(`  T1: COMMIT`)
console.log(`  relay: publicou [${await relayPorCursor()}], cursor = ${cursor}`)
const msgs = await esvaziar(ch)
console.log(`  outbox: ${(await um(db, 'SELECT count(*)::int AS n FROM outbox')).n} eventos | fila: ${msgs.length} [${msgs.map(m => m.id)}]`)
console.log(`  -> evento ${idLento} PERDIDO PARA SEMPRE. A sequence entrega ids na ordem do nextval,`)
console.log('     mas as linhas ficam visiveis na ordem do COMMIT. Sao ordens diferentes.')

titulo('2. mesmo cenario, relay por estado (publicado_em IS NULL)')
await resetar(db, ch)
const t1 = await transacaoLenta()
await db.query('SELECT criar_pedido(2, 100)')
console.log(`  relay: publicou ${await drenar(db, ch)}`)
await t1.lenta.query('COMMIT')
t1.lenta.release()
console.log(`  T1: COMMIT`)
console.log(`  relay: publicou ${await drenar(db, ch)}`)
const todas = await esvaziar(ch)
console.log(`  fila: ${todas.length} [${todas.map(m => m.id)}]`)
console.log('  -> nada perdido. Mas repare: a ordem na fila e 2, 1. Ordem global nao existe.')

await fechar()
