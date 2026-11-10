// 06 - Como o relay sabe que tem trabalho?
// Compara "olhar de tempos em tempos" (polling) com o banco avisando (LISTEN/NOTIFY).

import pg from 'pg'
import { abrir, resetar, titulo, drenar, um, esperar, PG_URL } from './lib.js'

const { db, ch, fechar } = await abrir()

const ouvinte = new pg.Client(PG_URL)
await ouvinte.connect()
await ouvinte.query('LISTEN outbox')
let avisos = 0
ouvinte.on('notification', () => avisos++)

titulo('1. NOTIFY e transacional: so chega no COMMIT')
await resetar(db, ch)
const c = await db.connect()
await c.query('BEGIN')
await c.query('SELECT criar_pedido(1, 100)')
await c.query('SELECT criar_pedido(2, 100)')
await c.query('SELECT criar_pedido(3, 100)')
await esperar(200)
console.log(`  3 inserts, sem COMMIT: ${avisos} avisos`)
await c.query('COMMIT')
await esperar(200)
console.log(`  depois do COMMIT: ${avisos} aviso  <- payloads iguais na mesma transacao viram um so`)
await c.query('BEGIN')
await c.query('SELECT criar_pedido(4, 100)')
await c.query('ROLLBACK')
c.release()
await esperar(200)
console.log(`  insert + ROLLBACK: ${avisos} aviso  <- nada novo`)

const PEDIDOS = 30

const latencia = async (nome, iniciar) => {
  await resetar(db, ch)
  const parar = iniciar()
  for (let id = 1; id <= PEDIDOS; id++) {
    await db.query('SELECT criar_pedido($1, 10)', [id])
    await esperar(20 + Math.random() * 60)
  }
  await esperar(1200)
  await parar()
  const r = await um(db, `SELECT count(*)::int AS n,
                                 round(avg(extract(epoch FROM publicado_em - criado_em) * 1000))::int AS media,
                                 round(max(extract(epoch FROM publicado_em - criado_em) * 1000))::int AS pior,
                                 (SELECT count(*) FROM outbox WHERE publicado_em IS NULL)::int AS sobrou
                            FROM outbox WHERE publicado_em IS NOT NULL`)
  console.log(`  ${nome.padEnd(22)} publicados ${r.n} | latencia media ${r.media}ms | pior ${r.pior}ms | sobrou ${r.sobrou}`)
}

const polling = intervalo => () => {
  let ligado = true
  const loop = (async () => {
    while (ligado) {
      await drenar(db, ch)
      await esperar(intervalo)
    }
  })()
  return async () => { ligado = false; await loop }
}

const porAviso = () => {
  let rodando = null
  let deNovo = false
  const acordar = async () => {
    if (rodando) { deNovo = true; return }
    rodando = (async () => {
      do { deNovo = false; await drenar(db, ch) } while (deNovo)
    })()
    await rodando
    rodando = null
  }
  ouvinte.on('notification', acordar)
  return async () => { ouvinte.off('notification', acordar); await rodando }
}

titulo(`2. latencia ate publicar, ${PEDIDOS} pedidos chegando aos poucos`)
await latencia('polling a cada 1000ms', polling(1000))
await latencia('polling a cada 100ms', polling(100))
await latencia('LISTEN/NOTIFY', porAviso)
console.log('  -> polling rapido gasta queries a toa. NOTIFY acorda so quando ha trabalho,')
console.log('     mas aviso perdido (ouvinte caiu) nao volta: mantenha um polling lento de reserva.')

await ouvinte.end()
await fechar()
