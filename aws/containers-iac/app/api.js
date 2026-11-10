// API: recebe pedidos de notificação pela web e guarda no banco.
// Ela NÃO fala com a fila. Quem leva para a fila é o dispatcher.

import { createServer } from 'node:http'
import { banco, log, aoEncerrar } from './lib.js'

const db = banco()
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
let drenando = false // vira true quando o programa está desligando

function responder(res, status, corpo) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(corpo))
}

async function lerJson(req) {
  let texto = ''
  for await (const parte of req) texto += parte
  return JSON.parse(texto)
}

// POST /v1/notifications: guarda uma notificação nova.
// A chave (Idempotency-Key) evita duplicar se o cliente mandar o mesmo pedido duas vezes.
async function criar(req, res) {
  const chave = req.headers['idempotency-key']
  if (!chave) return responder(res, 400, { erro: 'Idempotency-Key obrigatorio' })
  const corpo = await lerJson(req).catch(() => null)
  if (typeof corpo?.destinatario !== 'string' || typeof corpo?.mensagem !== 'string') {
    return responder(res, 422, { erro: 'destinatario e mensagem sao obrigatorios' })
  }
  // Num só comando: salva a notificação e coloca um aviso na "caixa de saída" (outbox).
  // Se a chave já existe, não faz nada.
  const nova = await db.query(
    `WITH n AS (INSERT INTO notifications (idempotency_key, recipient, body) VALUES ($1, $2, $3)
                ON CONFLICT (idempotency_key) DO NOTHING RETURNING id),
          o AS (INSERT INTO outbox (notification_id) SELECT id FROM n)
     SELECT id FROM n`,
    [chave, corpo.destinatario, corpo.mensagem]
  )
  // Criou agora: responde 202 ("aceito, vou entregar").
  if (nova.rowCount === 1) return responder(res, 202, { id: nova.rows[0].id })
  // Já existia: devolve a mesma notificação de antes.
  const { rows } = await db.query('SELECT id FROM notifications WHERE idempotency_key = $1', [chave])
  responder(res, 200, { id: rows[0].id, repetida: true })
}

// GET /v1/notifications/:id: mostra o status de uma notificação.
async function consultar(res, id) {
  if (!UUID.test(id)) return responder(res, 404, { erro: 'nao encontrada' })
  const { rows } = await db.query('SELECT id, status, created_at, delivered_at FROM notifications WHERE id = $1', [id])
  if (rows.length === 0) return responder(res, 404, { erro: 'nao encontrada' })
  responder(res, 200, rows[0])
}

// GET /health/ready: "estou pronto para trabalhar?". Só responde 200 se o banco responder.
// O balanceador usa isso para decidir se manda pedidos para esta cópia.
async function pronto(res) {
  if (drenando) return responder(res, 503, { pronto: false, motivo: 'drenando' })
  try {
    await db.query('SELECT 1')
    responder(res, 200, { pronto: true })
  } catch (e) {
    responder(res, 503, { pronto: false, motivo: e.message })
  }
}

// Decide qual função atende cada endereço.
// /health/live = "estou rodando?". Sempre 200 enquanto o programa estiver de pé.
async function rotear(req, res) {
  const { pathname } = new URL(req.url, 'http://x')
  if (req.method === 'GET' && pathname === '/health/live') return responder(res, 200, { vivo: true })
  if (req.method === 'GET' && pathname === '/health/ready') return pronto(res)
  if (req.method === 'POST' && pathname === '/v1/notifications') return criar(req, res)
  if (req.method === 'GET' && pathname.startsWith('/v1/notifications/')) return consultar(res, pathname.slice(18))
  responder(res, 404, { erro: 'rota inexistente' })
}

const servidor = createServer(async (req, res) => {
  const inicio = performance.now()
  try {
    await rotear(req, res)
  } catch (e) {
    log('erro', { erro: e.message })
    if (!res.headersSent) responder(res, 500, { erro: 'interno' })
  }
  if (!req.url.startsWith('/health')) {
    log('http', { metodo: req.method, rota: req.url, status: res.statusCode, ms: Math.round(performance.now() - inicio) })
  }
})

// Precisa ser maior que o tempo do balanceador da AWS (60 s), senão aparecem erros 502 aleatórios.
servidor.keepAliveTimeout = 65_000
servidor.listen(Number(process.env.PORT ?? 3000), () => log('ouvindo', { porta: servidor.address().port }))

// Ao desligar: para de aceitar pedidos, espera os que estão em andamento e fecha o banco.
aoEncerrar(async () => {
  drenando = true
  await new Promise(r => servidor.close(r))
  await db.end()
})
