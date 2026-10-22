import { banco, broker, declararFila, log, aoEncerrar, esperar, FILA } from './lib.js'

const db = banco()
const conn = await broker()
const ch = await conn.createConfirmChannel()
await declararFila(ch)
let ativo = true

async function rodada() {
  const c = await db.connect()
  try {
    await c.query('BEGIN')
    const { rows } = await c.query(
      'SELECT id, notification_id FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED'
    )
    if (rows.length === 0) {
      await c.query('COMMIT')
      return 0
    }
    for (const r of rows) {
      ch.sendToQueue(FILA, Buffer.from(JSON.stringify({ id: r.notification_id })), { persistent: true, messageId: String(r.id) })
    }
    await ch.waitForConfirms()
    await c.query('UPDATE outbox SET published_at = now() WHERE id = ANY($1)', [rows.map(r => r.id)])
    await c.query('COMMIT')
    return rows.length
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}

const loop = (async () => {
  while (ativo) {
    const n = await rodada()
    if (n > 0) log('publicadas', { n })
    else await esperar(200)
  }
})()

loop.catch(e => {
  log('dispatcher_caiu', { erro: e.message })
  process.exit(1)
})

log('iniciado')

aoEncerrar(async () => {
  ativo = false
  await loop
  await conn.close()
  await db.end()
})
