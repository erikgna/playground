import { banco, broker, declararFila, log, aoEncerrar, esperar, FILA } from './lib.js'

const ATRASO_PROVEDOR_MS = Number(process.env.ATRASO_PROVEDOR_MS ?? 0)
const db = banco()
const conn = await broker()
const ch = await conn.createChannel()
await declararFila(ch)
await ch.prefetch(Number(process.env.PREFETCH ?? 10))
let emVoo = 0

const { consumerTag } = await ch.consume(FILA, async m => {
  emVoo++
  try {
    const { id } = JSON.parse(m.content)
    await esperar(ATRASO_PROVEDOR_MS)
    const r = await db.query(
      `UPDATE notifications SET status = 'delivered', delivered_at = now() WHERE id = $1 AND status = 'pending'`,
      [id]
    )
    log('entregue', { id, efeito: r.rowCount === 1, reentrega: m.fields.redelivered })
    ch.ack(m)
  } catch (e) {
    log('falhou', { erro: e.message })
    ch.nack(m, false, true)
  } finally {
    emVoo--
  }
})

log('iniciado')

aoEncerrar(async () => {
  await ch.cancel(consumerTag)
  log('drenando', { emVoo })
  while (emVoo > 0) await esperar(50)
  await conn.close()
  await db.end()
})
