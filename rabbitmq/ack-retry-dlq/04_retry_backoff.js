// Licao 04: tentar de novo depois de um tempo (retry com espera).
import { conectar, esperar, titulo, limpar, publicar, contar, esvaziar } from './lib.js'

const EX = 'l04'
const DLX = 'l04.dlx'
const TRABALHO = 'l04.trabalho'
const DLQ = 'l04.dlq'
const ESPERAS = [200, 400, 800] // cada tentativa espera mais
const FILAS_ESPERA = ESPERAS.map(ms => `l04.espera.${ms}`) // uma fila para cada tempo
const MAX_TENTATIVAS = ESPERAS.length + 1

const conn = await conectar()
const pub = await conn.createConfirmChannel()

// Erro que nao adianta tentar de novo (ex.: cartao invalido).
class ErroPermanente extends Error {}

const consertado = new Set()
const tentativasPorId = {}

// Simula o processamento de um pedido:
// - ok: sempre funciona
// - instavel: falha 2 vezes e depois funciona
// - fora-do-ar: sempre falha (erro temporario)
// - permanente: falha com erro que nao tem jeito
const processar = pedido => {
  tentativasPorId[pedido.id] = (tentativasPorId[pedido.id] ?? 0) + 1
  if (consertado.has(pedido.id)) return
  if (pedido.tipo === 'permanente') throw new ErroPermanente('cartao invalido')
  if (pedido.tipo === 'instavel' && tentativasPorId[pedido.id] <= 2) throw new Error('gateway 503')
  if (pedido.tipo === 'fora-do-ar') throw new Error('gateway 503')
}

// Cria as filas: trabalho, DLQ e as filas de espera.
// Fila de espera: ninguem consome. Quando o tempo acaba, a mensagem volta para o trabalho.
const topologia = async (argsTrabalho, esperas) => {
  await limpar(pub, [TRABALHO, DLQ, ...FILAS_ESPERA, 'l04.espera.fixa'], [EX, DLX])
  await pub.assertExchange(EX, 'direct')
  await pub.assertExchange(DLX, 'direct')
  await pub.assertQueue(TRABALHO, { arguments: argsTrabalho })
  await pub.bindQueue(TRABALHO, EX, 'trabalho')
  await pub.assertQueue(DLQ)
  await pub.bindQueue(DLQ, DLX, 'morta')
  for (const [fila, ms] of esperas) {
    await pub.assertQueue(fila, { arguments: { 'x-message-ttl': ms, 'x-dead-letter-exchange': EX, 'x-dead-letter-routing-key': 'trabalho' } })
  }
}

// Envia os pedidos para a fila de trabalho.
const enviar = async pedidos => {
  for (const p of pedidos) pub.publish(EX, 'trabalho', Buffer.from(JSON.stringify(p)), { messageId: p.id, persistent: true })
  await pub.waitForConfirms()
}

// Liga o consumidor, envia os pedidos e espera todos terminarem.
const rodar = async (pedidos, handler, finalizados) => {
  const ch = await conn.createConfirmChannel()
  await ch.prefetch(10)
  const inicio = Date.now()
  const log = (id, texto) => console.log(`  +${String(Date.now() - inicio).padStart(4)}ms ${id.padEnd(12)} ${texto}`)
  await ch.consume(TRABALHO, msg => handler(ch, msg, JSON.parse(msg.content), log))
  await enviar(pedidos)
  while (finalizados() < pedidos.length) await esperar(20)
  await ch.close()
}

titulo('1. forma A: o consumidor reenvia para uma fila de espera (200, 400, 800ms)')
// Se a mensagem for rejeitada aqui, ela vai direto para a DLQ.
await topologia({ 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'morta' }, FILAS_ESPERA.map((f, i) => [f, ESPERAS[i]]))
let fim = 0
await rodar(
  [{ id: 'ok', tipo: 'ok' }, { id: 'instavel', tipo: 'instavel' }, { id: 'permanente', tipo: 'permanente' }, { id: 'fora-do-ar', tipo: 'fora-do-ar' }],
  async (ch, msg, pedido, log) => {
    const tentativa = msg.properties.headers['x-tentativa'] ?? 1 // nosso proprio contador
    try {
      processar(pedido)
      ch.ack(msg)
      log(pedido.id, `tentativa ${tentativa}: OK`)
      fim++
    } catch (e) {
      // Erro permanente ou tentativas esgotadas: manda para a DLQ.
      if (e instanceof ErroPermanente || tentativa >= MAX_TENTATIVAS) {
        ch.nack(msg, false, false)
        log(pedido.id, `tentativa ${tentativa}: ${e.message} -> DLQ`)
        fim++
        return
      }
      // Erro temporario: reenvia para a fila de espera com o contador +1.
      ch.sendToQueue(FILAS_ESPERA[tentativa - 1], msg.content, { ...msg.properties, headers: { ...msg.properties.headers, 'x-tentativa': tentativa + 1 } })
      await ch.waitForConfirms() // garante que a copia foi guardada...
      ch.ack(msg) // ...antes de apagar a original
      log(pedido.id, `tentativa ${tentativa}: ${e.message} -> espera ${ESPERAS[tentativa - 1]}ms`)
    }
  },
  () => fim
)
const naDlq = await esvaziar(pub, DLQ)
for (const m of naDlq) console.log(`  DLQ: ${m.properties.messageId} tentativas=${m.properties.headers['x-tentativa'] ?? 1} primeiro-motivo=${m.properties.headers['x-first-death-reason']} ultimo-motivo=${m.properties.headers['x-last-death-reason']}`)

titulo('2. forma B: o broker faz tudo. nack -> espera fixa de 300ms -> volta. Conta pelo x-death')
// Aqui, se a mensagem for rejeitada, ela vai para a fila de espera (e nao para a DLQ).
await topologia({ 'x-dead-letter-exchange': EX, 'x-dead-letter-routing-key': 'espera' }, [['l04.espera.fixa', 300]])
await pub.bindQueue('l04.espera.fixa', EX, 'espera')
for (const k of Object.keys(tentativasPorId)) delete tentativasPorId[k]
fim = 0
await rodar(
  [{ id: 'instavel', tipo: 'instavel' }, { id: 'fora-do-ar', tipo: 'fora-do-ar' }],
  async (ch, msg, pedido, log) => {
    // O broker conta as voltas no header x-death.
    const voltas = msg.properties.headers['x-death']?.find(d => d.queue === TRABALHO)?.count ?? 0
    try {
      processar(pedido)
      ch.ack(msg)
      log(pedido.id, `voltas=${voltas}: OK`)
      fim++
    } catch (e) {
      // Tentativas esgotadas: o consumidor mesmo envia para a DLQ.
      if (voltas + 1 >= MAX_TENTATIVAS) {
        ch.publish(DLX, 'morta', msg.content, msg.properties)
        await ch.waitForConfirms()
        ch.ack(msg)
        log(pedido.id, `voltas=${voltas}: ${e.message} -> DLQ (enviada pelo consumidor)`)
        fim++
        return
      }
      ch.nack(msg, false, false) // o broker leva para a espera
      log(pedido.id, `voltas=${voltas}: ${e.message} -> nack, o broker manda para a espera`)
    }
  },
  () => fim
)
for (const m of await esvaziar(pub, DLQ)) {
  console.log(`  DLQ: ${m.properties.messageId} x-death=${JSON.stringify(m.properties.headers['x-death'].map(d => `${d.queue}:${d.reason}:${d.count}`))}`)
}

titulo('3. armadilha: UMA fila de espera com tempo diferente POR MENSAGEM')
await limpar(pub, ['l04.espera.unica', 'l04.chegada'])
await pub.assertQueue('l04.chegada')
await pub.assertQueue('l04.espera.unica', { arguments: { 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': 'l04.chegada' } })
const inicio3 = Date.now()
await publicar(pub, 'l04.espera.unica', ['espera-2000ms'], { expiration: '2000' })
await publicar(pub, 'l04.espera.unica', ['espera-100ms'], { expiration: '100' })
const obs = await conn.createChannel()
await obs.consume('l04.chegada', m => { console.log(`  ${m.content} chegou depois de ${Date.now() - inicio3}ms`); obs.ack(m) })
await esperar(2300) // esperado: as duas chegam em ~2000ms (a de 100ms fica presa atras)
await obs.close()

titulo('4. reprocessar a DLQ depois de corrigir o bug')
await topologia({ 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'morta' }, [])
for (const m of naDlq) pub.publish(DLX, 'morta', m.content, m.properties) // devolve o que estava na DLQ da forma A
await pub.waitForConfirms()
console.log(`  DLQ tem ${await contar(pub, DLQ)} mensagens. Bug do gateway corrigido.`)
consertado.add('fora-do-ar')
const replay = await conn.createConfirmChannel()
const pendentes = await contar(replay, DLQ) // le o tamanho antes, para o loop ter fim
for (let i = 0; i < pendentes; i++) {
  const m = await replay.get(DLQ)
  const id = m.properties.messageId
  // Remove os headers "x-" para apagar o historico antigo.
  const limpos = Object.fromEntries(Object.entries(m.properties.headers).filter(([k]) => !k.startsWith('x-')))
  const destino = consertado.has(id) ? [EX, 'trabalho'] : [DLX, 'morta']
  replay.publish(...destino, m.content, { ...m.properties, headers: consertado.has(id) ? { ...limpos, 'x-reprocessada': true } : m.properties.headers })
  await replay.waitForConfirms()
  replay.ack(m)
  console.log(`  ${id}: ${consertado.has(id) ? 'enviada de volta para o trabalho' : 'erro permanente, continua na DLQ'}`)
}
await replay.close()
const final = await pub.get(TRABALHO, { noAck: true })
console.log(`  a fila de trabalho recebeu ${final.properties.messageId}, headers=${JSON.stringify(final.properties.headers)}`)
console.log(`  a DLQ ficou com ${await contar(pub, DLQ)}`)

await limpar(pub, ['l04.espera.unica', 'l04.chegada'])
await conn.close()
