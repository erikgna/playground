// Worker: pega notificações da fila e "entrega" (aqui a entrega é simulada).

import { banco, broker, declararFila, log, aoEncerrar, esperar, FILA } from './lib.js'

// Simula quanto tempo o serviço de e-mail leva para responder (usado nos experimentos).
const ATRASO_PROVEDOR_MS = Number(process.env.ATRASO_PROVEDOR_MS ?? 0)
const db = banco()
const conn = await broker()
const ch = await conn.createChannel()
await declararFila(ch)
// Pega no máximo N mensagens por vez (padrão 10).
await ch.prefetch(Number(process.env.PREFETCH ?? 10))
let emVoo = 0 // quantas mensagens estão sendo processadas agora

const { consumerTag } = await ch.consume(FILA, async m => {
  emVoo++
  try {
    const { id } = JSON.parse(m.content)
    await esperar(ATRASO_PROVEDOR_MS) // aqui seria o envio do e-mail de verdade
    // Marca como entregue. O "status = 'pending'" evita marcar duas vezes.
    const r = await db.query(
      `UPDATE notifications SET status = 'delivered', delivered_at = now() WHERE id = $1 AND status = 'pending'`,
      [id]
    )
    log('entregue', { id, efeito: r.rowCount === 1, reentrega: m.fields.redelivered })
    ch.ack(m) // avisa a fila: "pronto, pode apagar"
  } catch (e) {
    log('falhou', { erro: e.message })
    ch.nack(m, false, true) // devolve para a fila para tentar de novo
  } finally {
    emVoo--
  }
})

log('iniciado')

// Ao desligar: para de pegar mensagens novas, termina as que já pegou e só então fecha.
aoEncerrar(async () => {
  await ch.cancel(consumerTag)
  log('drenando', { emVoo })
  while (emVoo > 0) await esperar(50)
  await conn.close()
  await db.end()
})
