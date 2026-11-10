// Funções usadas pelos 4 programas (api, dispatcher, worker, migrate).

import pg from 'pg'
import amqp from 'amqplib'

// Nome da fila onde ficam as notificações esperando entrega.
export const FILA = 'delivery.email'

// Pausa por alguns milissegundos.
export const esperar = ms => new Promise(r => setTimeout(r, ms))

// Escreve uma linha de log em JSON (fácil de buscar depois).
export const log = (msg, campos = {}) =>
  console.log(JSON.stringify({ ts: new Date().toISOString(), servico: process.env.SERVICO ?? 'app', msg, ...campos }))

let encerrando = false

// Abre a conexão com o banco. Os dados (host, senha...) vêm das variáveis PGHOST, PGUSER etc.
export function banco() {
  const pool = new pg.Pool({ max: Number(process.env.PG_POOL_MAX ?? 10), connectionTimeoutMillis: 2000 })
  pool.on('error', e => log('pg_erro', { erro: e.message }))
  return pool
}

// Conecta na fila (RabbitMQ).
// Se a conexão cair, o programa simplesmente fecha. Quem o iniciou (Docker ou AWS) liga de novo.
export async function broker() {
  const conn = await amqp.connect({
    protocol: process.env.AMQP_PROTOCOL ?? 'amqp',
    hostname: process.env.AMQP_HOST,
    port: Number(process.env.AMQP_PORT ?? 5672),
    username: process.env.AMQP_USER,
    password: process.env.AMQP_PASSWORD
  })
  conn.on('error', e => log('broker_erro', { erro: e.message }))
  conn.on('close', () => {
    if (encerrando) return
    log('broker_caiu')
    process.exit(1)
  })
  return conn
}

// Garante que a fila existe. "durable" = a fila sobrevive se o RabbitMQ reiniciar.
export const declararFila = ch => ch.assertQueue(FILA, { durable: true, arguments: { 'x-queue-type': 'quorum' } })

// Quando o sistema pede para o programa parar (SIGTERM), roda `fn` para terminar o trabalho com calma.
// Sem isso, o programa seria morto à força depois de alguns segundos.
export function aoEncerrar(fn) {
  const handler = async sinal => {
    if (encerrando) return
    encerrando = true
    const inicio = performance.now()
    log('encerrando', { sinal })
    try {
      await fn()
      log('encerrado', { ms: Math.round(performance.now() - inicio) })
      process.exit(0)
    } catch (e) {
      log('encerramento_falhou', { erro: e.message })
      process.exit(1)
    }
  }
  process.on('SIGTERM', handler)
  process.on('SIGINT', handler)
}
