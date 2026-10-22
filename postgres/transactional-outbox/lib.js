import { readFileSync } from 'node:fs'
import pg from 'pg'
import amqp from 'amqplib'

export const EX = 'outbox.pedidos'
export const FILA = 'outbox.pedidos.eventos'
export const PG_URL = 'postgres://postgres:postgres@localhost:5438/loja'
export const AMQP_URL = 'amqp://guest:guest@localhost:5674'

const SETUP = readFileSync(new URL('./sql/01_setup.sql', import.meta.url), 'utf8')

export const esperar = ms => new Promise(r => setTimeout(r, ms))

export const titulo = t => console.log(`\n=== ${t} ===`)

export async function abrir() {
  const db = new pg.Pool({ connectionString: PG_URL, max: 20 })
  db.on('connect', c => c.on('error', () => {}))
  const conn = await amqp.connect(AMQP_URL)
  const ch = await conn.createConfirmChannel()
  return { db, conn, ch, fechar: async () => { await conn.close(); await db.end() } }
}

export async function resetar(db, ch) {
  await db.query(`SET client_min_messages = warning; ${SETUP}`)
  await ch.deleteQueue(FILA)
  await ch.deleteExchange(EX)
  await ch.assertExchange(EX, 'topic')
  await ch.assertQueue(FILA)
  await ch.bindQueue(FILA, EX, '#')
}

export const um = async (db, sql, params) => (await db.query(sql, params)).rows[0]

export async function pendentes(db) {
  return (await um(db, 'SELECT count(*)::int AS n FROM outbox WHERE publicado_em IS NULL')).n
}

const SELECAO = {
  livre: `SELECT id, agregado_id, tipo, payload FROM outbox
           WHERE publicado_em IS NULL ORDER BY id LIMIT $1`,
  travado: `SELECT id, agregado_id, tipo, payload FROM outbox
             WHERE publicado_em IS NULL ORDER BY id LIMIT $1 FOR UPDATE`,
  pulando: `SELECT id, agregado_id, tipo, payload FROM outbox
             WHERE publicado_em IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
  ordenado: `SELECT o.id, o.agregado_id, o.tipo, o.payload FROM outbox o
              WHERE o.publicado_em IS NULL
                AND NOT EXISTS (SELECT 1 FROM outbox a
                                 WHERE a.agregado_id = o.agregado_id
                                   AND a.publicado_em IS NULL
                                   AND a.id < o.id)
              ORDER BY o.id LIMIT $1 FOR UPDATE SKIP LOCKED`
}

async function comTimeout(promessa, ms) {
  let timer
  const estouro = new Promise((_, rejeitar) => {
    timer = setTimeout(() => rejeitar(new Error(`sem confirm do broker em ${ms}ms`)), ms)
  })
  try {
    return await Promise.race([promessa, estouro])
  } finally {
    clearTimeout(timer)
  }
}

export async function relay(db, ch, { lote = 100, modo = 'pulando', antesDoPublish, antesDoCommit, timeoutMs = 5000 } = {}) {
  const c = await db.connect()
  try {
    await c.query('BEGIN')
    const { rows } = await c.query(SELECAO[modo], [lote])
    if (rows.length === 0) {
      await c.query('COMMIT')
      return 0
    }
    if (antesDoPublish) await antesDoPublish(rows)
    for (const r of rows) {
      ch.publish(EX, r.tipo, Buffer.from(JSON.stringify(r.payload)), { persistent: true, messageId: String(r.id) })
    }
    await comTimeout(ch.waitForConfirms(), timeoutMs)
    if (antesDoCommit) await antesDoCommit(rows)
    await c.query('UPDATE outbox SET publicado_em = clock_timestamp() WHERE id = ANY($1)', [rows.map(r => r.id)])
    await c.query('COMMIT')
    return rows.length
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}

export async function drenar(db, ch, opcoes) {
  let total = 0
  let n
  while ((n = await relay(db, ch, opcoes)) > 0) total += n
  return total
}

export async function esvaziar(ch) {
  const lidas = []
  let m
  while ((m = await ch.get(FILA, { noAck: true }))) {
    lidas.push({ id: m.properties.messageId, tipo: m.fields.routingKey, payload: JSON.parse(m.content) })
  }
  return lidas
}

export async function consumir(db, msgs) {
  const resultado = { processada: 0, duplicada: 0 }
  for (const m of msgs) {
    const { r } = await um(db, 'SELECT processar($1, $2, $3) AS r', [m.id ?? 'sem-id', m.tipo, m.payload.pedido])
    resultado[r]++
  }
  return resultado
}

export function duplicatas(msgs) {
  const vistos = new Map()
  for (const m of msgs) vistos.set(m.id, (vistos.get(m.id) ?? 0) + 1)
  return [...vistos.values()].filter(n => n > 1).length
}
