// Licao 03: nack (nao consegui processar) e a DLQ (fila de mensagens com problema).
import { conectar, esperar, titulo, limpar, publicar, contar, esvaziar } from './lib.js'

const FILA = 'l03'
const DLX = 'l03.dlx' // caminho ate a DLQ
const DLQ = 'l03.dlq' // fila das mensagens com problema

const conn = await conectar()
const pub = await conn.createConfirmChannel()

// Recria a fila principal e a DLQ do zero.
const recriar = async argumentos => {
  await limpar(pub, [FILA, DLQ], [DLX])
  await pub.assertExchange(DLX, 'direct')
  await pub.assertQueue(DLQ)
  await pub.bindQueue(DLQ, DLX, 'falhou')
  await pub.assertQueue(FILA, { arguments: argumentos })
}

// Coloca uma mensagem "veneno" (sempre falha) na frente de 3 mensagens boas.
// requeue=true: a mensagem volta para a fila. requeue=false: nao volta.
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
      return ch.nack(msg, false, requeue) // "nao consegui"
    }
    entregas.ok++
    ch.ack(msg)
  })
  await esperar(1000)
  await ch.close()
  console.log(`  em 1s: veneno entregue ${entregas.veneno}x, boas processadas ${entregas.ok}, sobraram na fila ${await contar(pub, FILA)}`)
  console.log(`  ordem das primeiras entregas: ${ordem.join(', ')}`)
}

titulo('1. fila classic: nack com "volta para a fila" numa mensagem que sempre falha')
await veneno('classic', true) // esperado: loop infinito, fila travada

titulo('2. fila quorum: mesmo teste')
await veneno('quorum', true) // esperado: apagada depois de 20 tentativas

titulo('3. nack sem voltar para a fila, SEM DLQ')
await veneno('classic', false) // esperado: mensagem apagada

titulo('4. nack sem voltar para a fila, COM DLQ')
await recriar({ 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'falhou' })
await publicar(pub, FILA, ['pedido-42'], { headers: { 'x-tentativa': 1 }, messageId: 'id-42' })
const m = await pub.get(FILA)
pub.nack(m, false, false)
await esperar(100)
const [morta] = await esvaziar(pub, DLQ)
console.log(`  na DLQ: ${morta.content}, messageId=${morta.properties.messageId}, routingKey=${morta.fields.routingKey}`)
// O header x-death conta por que a mensagem morreu e quantas vezes.
console.log(`  headers: ${JSON.stringify(morta.properties.headers, null, 2).replaceAll('\n', '\n  ')}`)

titulo('5. nack de varias mensagens de uma vez ("multiple")')
await recriar({ 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'falhou' })
await publicar(pub, FILA, ['m-1', 'm-2', 'm-3', 'm-4'])
const ch5 = await conn.createChannel()
const pegas = [await ch5.get(FILA), await ch5.get(FILA), await ch5.get(FILA)]
ch5.nack(pegas[2], true, false) // nack da m-3 e de todas antes dela
await esperar(100)
console.log(`  nack(m-3, multiple): DLQ recebeu ${(await esvaziar(pub, DLQ)).map(x => x.content).join(', ')}, fila tem ${await contar(pub, FILA)}`)
await ch5.close()

titulo('6. outros motivos para ir para a DLQ: tempo vencido e fila cheia')
// TTL de 100ms e no maximo 2 mensagens na fila.
await recriar({ 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'falhou', 'x-message-ttl': 100, 'x-max-length': 2 })
await publicar(pub, FILA, ['velha', 'meio', 'nova'])
await esperar(300)
for (const x of await esvaziar(pub, DLQ)) console.log(`  DLQ: ${x.content} motivo=${x.properties.headers['x-first-death-reason']}`)

await conn.close()
