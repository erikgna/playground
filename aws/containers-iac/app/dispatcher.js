// Dispatcher: lê a "caixa de saída" (outbox) no banco e coloca cada notificação na fila.

import { banco, broker, declararFila, log, aoEncerrar, esperar, FILA } from './lib.js'

const db = banco()
const conn = await broker()
// Canal com confirmação: o RabbitMQ avisa quando realmente guardou cada mensagem.
const ch = await conn.createConfirmChannel()
await declararFila(ch)
let ativo = true

// Uma rodada: pega até 100 pendentes, manda para a fila e marca como enviadas.
async function rodada() {
  const c = await db.connect()
  try {
    await c.query('BEGIN')
    // SKIP LOCKED: se houver mais de um dispatcher, cada um pega linhas diferentes.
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
    // Só marca como enviada depois que o RabbitMQ confirmou. Assim nada se perde.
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

// Repete para sempre. Se não há nada, espera 200 ms e tenta de novo.
const loop = (async () => {
  while (ativo) {
    const n = await rodada()
    if (n > 0) log('publicadas', { n })
    else await esperar(200)
  }
})()

// Qualquer erro: fecha o programa e deixa o Docker/AWS ligar de novo.
loop.catch(e => {
  log('dispatcher_caiu', { erro: e.message })
  process.exit(1)
})

log('iniciado')

// Ao desligar: termina a rodada atual e fecha as conexões.
aoEncerrar(async () => {
  ativo = false
  await loop
  await conn.close()
  await db.end()
})
