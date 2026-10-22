import { conectar, esperar, titulo, limpar, publicar, contar } from './lib.js'

const FILA = 'l02'
const TOTAL = 20

const conn = await conectar()
const pub = await conn.createConfirmChannel()

const consumidor = async (prefetch, estado) => {
  const ch = await conn.createChannel()
  if (prefetch) await ch.prefetch(prefetch)
  Object.assign(estado, { feitas: 0, emVoo: 0, picoEmVoo: 0 })
  await ch.consume(FILA, async msg => {
    estado.emVoo++
    estado.picoEmVoo = Math.max(estado.picoEmVoo, estado.emVoo)
    await esperar(50)
    estado.emVoo--
    estado.feitas++
    ch.ack(msg)
  })
  return ch
}

const dividir = async prefetch => {
  await limpar(pub, [FILA])
  await pub.assertQueue(FILA)
  await publicar(pub, FILA, Array.from({ length: TOTAL }, (_, i) => `msg-${i + 1}`))
  const a = {}
  const b = {}
  const inicio = Date.now()
  const chA = await consumidor(prefetch, a)
  await esperar(20)
  const chB = await consumidor(prefetch, b)
  while (a.feitas + b.feitas < TOTAL) await esperar(5)
  console.log(`  A: ${a.feitas} msgs, pico em voo ${a.picoEmVoo} | B: ${b.feitas} msgs, pico em voo ${b.picoEmVoo} | total ${Date.now() - inicio}ms`)
  await chA.close()
  await chB.close()
}

titulo(`1. sem prefetch: ${TOTAL} msgs, A conecta 20ms antes de B, handler async de 50ms`)
await dividir(0)

titulo('2. prefetch 1')
await dividir(1)

titulo('3. prefetch 5')
await dividir(5)

titulo('4. consumidor esquece o ack (x-consumer-timeout: 2000ms)')
await limpar(pub, [FILA])
await pub.assertQueue(FILA, { arguments: { 'x-consumer-timeout': 2000 } })
await publicar(pub, FILA, ['msg-1'])
const esquecido = await conn.createChannel()
const fechou = new Promise(r => esquecido.on('error', e => r(e.message)))
const inicio = Date.now()
await esquecido.consume(FILA, msg => console.log(`  recebeu ${msg.content}, nunca vai dar ack`))
const erro = await fechou
console.log(`  canal fechado apos ${Date.now() - inicio}ms: ${erro}`)
console.log(`  prontas na fila depois do fechamento: ${await contar(pub, FILA)}`)

await conn.close()
