// Licao 05: a fila quorum conta quantas vezes entregou cada mensagem.
// Passou do limite, a mensagem vai para a DLQ (ou e apagada).
import { conectar, esperar, titulo, limpar, publicar, contar, esvaziar } from './lib.js'

const FILA = 'l05'
const DLX = 'l05.dlx'
const DLQ = 'l05.dlq'

const conn = await conectar()
const pub = await conn.createConfirmChannel()

// Recria a fila quorum. ligarDlq=false cria o caminho para a DLQ, mas sem a DLQ no fim.
const recriar = async (argumentos, ligarDlq = true) => {
  await limpar(pub, [FILA, DLQ], [DLX])
  await pub.assertExchange(DLX, 'fanout')
  if (ligarDlq) {
    await pub.assertQueue(DLQ)
    await pub.bindQueue(DLQ, DLX, '')
  }
  await pub.assertQueue(FILA, { arguments: { 'x-queue-type': 'quorum', ...argumentos } })
}

// Pega a mensagem e da nack com "volta para a fila", algumas vezes.
const falharVariasVezes = async vezes => {
  for (let i = 0; i < vezes; i++) {
    const c = await conn.createChannel()
    const m = await c.get(FILA)
    if (m) c.nack(m, false, true)
    await c.close()
  }
}

titulo('1. limite de 3 entregas: nack com "volta para a fila" ate estourar')
await recriar({ 'x-delivery-limit': 3, 'x-dead-letter-exchange': DLX })
await publicar(pub, FILA, ['veneno'])
const ch = await conn.createChannel()
await ch.prefetch(1)
await ch.consume(FILA, msg => {
  console.log(`  entrega: reentregue=${msg.fields.redelivered} contador=${msg.properties.headers['x-delivery-count'] ?? '(nenhum)'}`)
  ch.nack(msg, false, true)
})
await esperar(500)
await ch.close()
for (const m of await esvaziar(pub, DLQ)) console.log(`  DLQ: ${m.content} motivo=${m.properties.headers['x-last-death-reason']}`)

titulo('2. o consumidor cair tambem conta? (fecha o canal sem ack, 4 vezes)')
await recriar({ 'x-delivery-limit': 3, 'x-dead-letter-exchange': DLX })
await publicar(pub, FILA, ['pedido-1'])
for (let i = 1; i <= 4; i++) {
  const c = await conn.createChannel()
  const m = await c.get(FILA)
  console.log(`  queda ${i}: ${m ? `pegou, contador=${m.properties.headers['x-delivery-count'] ?? '(nenhum)'}` : 'fila vazia'}`)
  await c.close() // simula a queda
}
console.log(`  fila=${await contar(pub, FILA)} DLQ=${await contar(pub, DLQ)}`)

titulo('3. a DLQ ainda nao existe (modo padrao): estourou o limite e...')
await recriar({ 'x-delivery-limit': 1, 'x-dead-letter-exchange': DLX }, false)
await publicar(pub, FILA, ['pedido-2'])
await falharVariasVezes(3)
await pub.assertQueue(DLQ) // a DLQ so e criada agora
await pub.bindQueue(DLQ, DLX, '')
await esperar(300)
console.log(`  fila=${await contar(pub, FILA)} DLQ (criada depois)=${await contar(pub, DLQ)}  -> mensagem perdida`)

titulo('4. mesmo teste no modo "at-least-once" (o broker segura a mensagem)')
await recriar({ 'x-delivery-limit': 1, 'x-dead-letter-exchange': DLX, 'x-dead-letter-strategy': 'at-least-once', 'x-overflow': 'reject-publish' }, false)
await publicar(pub, FILA, ['pedido-3'])
await falharVariasVezes(3)
console.log(`  sem DLQ: fila=${await contar(pub, FILA)}, a mensagem esta guardada pelo broker esperando a DLQ`)
await pub.assertQueue(DLQ)
await pub.bindQueue(DLQ, DLX, '')
const inicio = Date.now()
while (await contar(pub, DLQ) === 0 && Date.now() - inicio < 10000) await esperar(100)
console.log(`  DLQ criada: DLQ=${await contar(pub, DLQ)} depois de ${Date.now() - inicio}ms`)

titulo('5. sem limite configurado e sem DLQ (padrao do RabbitMQ 4.x)')
await recriar({}, false)
await publicar(pub, FILA, ['sem-limite'])
const c5 = await conn.createChannel()
let entregas = 0
await c5.consume(FILA, m => { entregas++; c5.nack(m, false, true) })
await esperar(1000)
await c5.close()
console.log(`  entregas: ${entregas}, fila=${await contar(pub, FILA)}  -> apagada sem aviso`)

await limpar(pub, [FILA, DLQ], [DLX])
await conn.close()
