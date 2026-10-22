import { conectar, esperar, titulo, limpar, publicar, contar, esvaziar } from './lib.js'

const FILA = 'l05'
const DLX = 'l05.dlx'
const DLQ = 'l05.dlq'

const conn = await conectar()
const pub = await conn.createConfirmChannel()

const recriar = async (argumentos, ligarDlq = true) => {
  await limpar(pub, [FILA, DLQ], [DLX])
  await pub.assertExchange(DLX, 'fanout')
  if (ligarDlq) {
    await pub.assertQueue(DLQ)
    await pub.bindQueue(DLQ, DLX, '')
  }
  await pub.assertQueue(FILA, { arguments: { 'x-queue-type': 'quorum', ...argumentos } })
}

titulo('1. quorum, x-delivery-limit 3, DLX: nack(requeue=true) ate estourar')
await recriar({ 'x-delivery-limit': 3, 'x-dead-letter-exchange': DLX })
await publicar(pub, FILA, ['veneno'])
const ch = await conn.createChannel()
await ch.prefetch(1)
await ch.consume(FILA, msg => {
  console.log(`  entrega: redelivered=${msg.fields.redelivered} x-delivery-count=${msg.properties.headers['x-delivery-count'] ?? '(ausente)'}`)
  ch.nack(msg, false, true)
})
await esperar(500)
await ch.close()
for (const m of await esvaziar(pub, DLQ)) console.log(`  DLQ: ${m.content} reason=${m.properties.headers['x-last-death-reason']}`)

titulo('2. o que conta como entrega? queda do consumidor (canal fechado sem ack) 3x')
await recriar({ 'x-delivery-limit': 3, 'x-dead-letter-exchange': DLX })
await publicar(pub, FILA, ['pedido-1'])
for (let i = 1; i <= 4; i++) {
  const c = await conn.createChannel()
  const m = await c.get(FILA)
  console.log(`  queda ${i}: ${m ? `pegou, x-delivery-count=${m.properties.headers['x-delivery-count'] ?? '(ausente)'}` : 'fila vazia'}`)
  await c.close()
}
console.log(`  fila=${await contar(pub, FILA)} DLQ=${await contar(pub, DLQ)}`)

titulo('3. DLX sem fila ligada (at-most-once, padrao): estourou o limite e...')
await recriar({ 'x-delivery-limit': 1, 'x-dead-letter-exchange': DLX }, false)
await publicar(pub, FILA, ['pedido-2'])
for (let i = 0; i < 3; i++) {
  const c = await conn.createChannel()
  const m = await c.get(FILA)
  if (m) c.nack(m, false, true)
  await c.close()
}
await pub.assertQueue(DLQ)
await pub.bindQueue(DLQ, DLX, '')
await esperar(300)
console.log(`  fila=${await contar(pub, FILA)} DLQ (ligada depois)=${await contar(pub, DLQ)}  -> mensagem perdida`)

titulo('4. mesmo cenario com x-dead-letter-strategy at-least-once')
await recriar({ 'x-delivery-limit': 1, 'x-dead-letter-exchange': DLX, 'x-dead-letter-strategy': 'at-least-once', 'x-overflow': 'reject-publish' }, false)
await publicar(pub, FILA, ['pedido-3'])
for (let i = 0; i < 3; i++) {
  const c = await conn.createChannel()
  const m = await c.get(FILA)
  if (m) c.nack(m, false, true)
  await c.close()
}
console.log(`  sem rota: fila=${await contar(pub, FILA)}, a mensagem esta retida pelo broker esperando rota`)
await pub.assertQueue(DLQ)
await pub.bindQueue(DLQ, DLX, '')
const inicio = Date.now()
while (await contar(pub, DLQ) === 0 && Date.now() - inicio < 10000) await esperar(100)
console.log(`  fila ligada: DLQ=${await contar(pub, DLQ)} apos ${Date.now() - inicio}ms`)

titulo('5. limite padrao no RabbitMQ 4.x, sem x-delivery-limit e sem DLX')
await recriar({}, false)
await publicar(pub, FILA, ['sem-limite-explicito'])
const c5 = await conn.createChannel()
let entregas = 0
await c5.consume(FILA, m => { entregas++; c5.nack(m, false, true) })
await esperar(1000)
await c5.close()
console.log(`  entregas: ${entregas}, fila=${await contar(pub, FILA)}  -> descartada em silencio`)

await limpar(pub, [FILA, DLQ], [DLX])
await conn.close()
