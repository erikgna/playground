import { conectar, esperar, titulo, limpar, publicar, contar, esvaziar } from './lib.js'

const FILA = 'l03'
const DLX = 'l03.dlx'
const DLQ = 'l03.dlq'

const conn = await conectar()
const pub = await conn.createConfirmChannel()

const recriar = async argumentos => {
  await limpar(pub, [FILA, DLQ], [DLX])
  await pub.assertExchange(DLX, 'direct')
  await pub.assertQueue(DLQ)
  await pub.bindQueue(DLQ, DLX, 'falhou')
  await pub.assertQueue(FILA, { arguments: argumentos })
}

const veneno = async (tipo, requeue) => {
  await recriar({ 'x-queue-type': tipo })
  await publicar(pub, FILA, ['veneno', 'ok-1', 'ok-2', 'ok-3'])
  const ch = await conn.createChannel()
  await ch.prefetch(1)
  const entregas = { veneno: 0, ok: 0 }
  const ordem = []
  await ch.consume(FILA, msg => {
    const texto = msg.content.toString()
    if (ordem.length < 8) ordem.push(texto)
    if (texto === 'veneno') {
      entregas.veneno++
      return ch.nack(msg, false, requeue)
    }
    entregas.ok++
    ch.ack(msg)
  })
  await esperar(1000)
  await ch.close()
  console.log(`  em 1s: veneno entregue ${entregas.veneno}x, boas processadas ${entregas.ok}, sobraram na fila ${await contar(pub, FILA)}`)
  console.log(`  ordem das primeiras entregas: ${ordem.join(', ')}`)
}

titulo('1. classic queue, nack(requeue=true) numa mensagem que sempre falha')
await veneno('classic', true)

titulo('2. quorum queue, mesmo cenario')
await veneno('quorum', true)

titulo('3. nack(requeue=false) SEM dead-letter exchange')
await veneno('classic', false)

titulo('4. nack(requeue=false) COM dead-letter exchange')
await recriar({ 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'falhou' })
await publicar(pub, FILA, ['pedido-42'], { headers: { 'x-tentativa': 1 }, messageId: 'id-42' })
const m = await pub.get(FILA)
pub.nack(m, false, false)
await esperar(100)
const [morta] = await esvaziar(pub, DLQ)
console.log(`  na DLQ: ${morta.content}, messageId=${morta.properties.messageId}, routingKey=${morta.fields.routingKey}`)
console.log(`  headers: ${JSON.stringify(morta.properties.headers, null, 2).replaceAll('\n', '\n  ')}`)

titulo('5. reject e nack sao iguais para 1 mensagem. nack tem "multiple"')
await recriar({ 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'falhou' })
await publicar(pub, FILA, ['m-1', 'm-2', 'm-3', 'm-4'])
const ch5 = await conn.createChannel()
const pegas = [await ch5.get(FILA), await ch5.get(FILA), await ch5.get(FILA)]
ch5.nack(pegas[2], true, false)
await esperar(100)
console.log(`  nack(m-3, multiple=true): DLQ recebeu ${(await esvaziar(pub, DLQ)).map(x => x.content).join(', ')}, fila tem ${await contar(pub, FILA)}`)
await ch5.close()

titulo('6. outros motivos de dead-letter: TTL expirado e fila cheia')
await recriar({ 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'falhou', 'x-message-ttl': 100, 'x-max-length': 2 })
await publicar(pub, FILA, ['velha', 'meio', 'nova'])
await esperar(300)
for (const x of await esvaziar(pub, DLQ)) console.log(`  DLQ: ${x.content} reason=${x.properties.headers['x-first-death-reason']}`)

await conn.close()
