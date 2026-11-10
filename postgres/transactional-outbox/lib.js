// Funcoes usadas por todos os scripts.

import { readFileSync } from 'node:fs'
import pg from 'pg'
import amqp from 'amqplib'

// Nomes e enderecos.
export const EX = 'outbox.pedidos'               // exchange (onde publicamos)
export const FILA = 'outbox.pedidos.eventos'     // fila (onde as mensagens ficam)
export const PG_URL = 'postgres://postgres:postgres@localhost:5438/loja'
export const AMQP_URL = 'amqp://guest:guest@localhost:5674'

const SETUP = readFileSync(new URL('./sql/01_setup.sql', import.meta.url), 'utf8')

export const esperar = ms => new Promise(r => setTimeout(r, ms))

export const titulo = t => console.log(`\n=== ${t} ===`)

// Conecta no banco e no RabbitMQ.
// "Confirm channel": o RabbitMQ responde "recebi" para cada mensagem.
export async function abrir() {
  const db = new pg.Pool({ connectionString: PG_URL, max: 20 })
  db.on('connect', c => c.on('error', () => {}))
  const conn = await amqp.connect(AMQP_URL)
  const ch = await conn.createConfirmChannel()
  return { db, conn, ch, fechar: async () => { await conn.close(); await db.end() } }
}

// Volta tudo ao inicio: recria tabelas e a fila vazia.
export async function resetar(db, ch) {
  await db.query(`SET client_min_messages = warning; ${SETUP}`)
  await ch.deleteQueue(FILA)
  await ch.deleteExchange(EX)
  await ch.assertExchange(EX, 'topic')
  await ch.assertQueue(FILA)
  await ch.bindQueue(FILA, EX, '#')
}

// Roda uma query e devolve a 1a linha.
export const um = async (db, sql, params) => (await db.query(sql, params)).rows[0]

// Quantos avisos ainda nao foram para a fila.
export async function pendentes(db) {
  return (await um(db, 'SELECT count(*)::int AS n FROM outbox WHERE publicado_em IS NULL')).n
}

// 4 jeitos de o relay pegar os avisos pendentes:
//   livre    -> sem trava. Varios relays pegam as mesmas linhas.
//   travado  -> FOR UPDATE. Um espera o outro.
//   pulando  -> FOR UPDATE SKIP LOCKED. Cada um pula o que outro pegou.
//   ordenado -> igual "pulando", mas so pega um aviso se nao houver
//               um mais antigo do mesmo pedido esperando.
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

// Espera uma promessa, mas desiste depois de "ms".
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

// O RELAY: leva um lote de avisos da outbox para a fila.
//   1. abre transacao e pega um lote de pendentes
//   2. publica cada um (messageId = id da outbox, sempre o mesmo)
//   3. espera o RabbitMQ confirmar
//   4. marca como publicado e faz COMMIT
// Se algo falhar, ROLLBACK: os avisos continuam pendentes.
// antesDoPublish / antesDoCommit: ganchos para simular atraso ou queda.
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

// Roda o relay ate nao sobrar nada pendente.
export async function drenar(db, ch, opcoes) {
  let total = 0
  let n
  while ((n = await relay(db, ch, opcoes)) > 0) total += n
  return total
}

// Tira todas as mensagens da fila e devolve numa lista.
export async function esvaziar(ch) {
  const lidas = []
  let m
  while ((m = await ch.get(FILA, { noAck: true }))) {
    lidas.push({ id: m.properties.messageId, tipo: m.fields.routingKey, payload: JSON.parse(m.content) })
  }
  return lidas
}

// Quem RECEBE: passa cada mensagem pelo inbox e conta
// quantas foram tratadas e quantas eram repetidas.
export async function consumir(db, msgs) {
  const resultado = { processada: 0, duplicada: 0 }
  for (const m of msgs) {
    const { r } = await um(db, 'SELECT processar($1, $2, $3) AS r', [m.id ?? 'sem-id', m.tipo, m.payload.pedido])
    resultado[r]++
  }
  return resultado
}

// Quantos ids apareceram mais de uma vez na fila.
export function duplicatas(msgs) {
  const vistos = new Map()
  for (const m of msgs) vistos.set(m.id, (vistos.get(m.id) ?? 0) + 1)
  return [...vistos.values()].filter(n => n > 1).length
}
