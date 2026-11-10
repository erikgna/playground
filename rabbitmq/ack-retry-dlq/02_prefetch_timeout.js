// Licao 02: como o prefetch divide o trabalho entre consumidores,
// e o que acontece quando um consumidor nunca da ack.
import { conectar, esperar, titulo, limpar, publicar, contar } from './lib.js'

const FILA = 'l02'
const TOTAL = 20

const conn = await conectar()
const pub = await conn.createConfirmChannel()

// Cria um consumidor que leva 50ms por mensagem e anota quantas fez.
const consumidor = async (prefetch, estado) => {
  const ch = await conn.createChannel()
  if (prefetch) await ch.prefetch(prefetch) // 0 = sem limite
  Object.assign(estado, { feitas: 0, emVoo: 0, picoEmVoo: 0 })
  await ch.consume(FILA, async msg => {
    estado.emVoo++ // mensagens sendo processadas agora
    estado.picoEmVoo = Math.max(estado.picoEmVoo, estado.emVoo)
    await esperar(50) // finge um trabalho
    estado.emVoo--
    estado.feitas++
    ch.ack(msg)
  })
  return ch
}

// Envia 20 mensagens e ve como elas se dividem entre A e B.
const dividir = async prefetch => {
  await limpar(pub, [FILA])
  await pub.assertQueue(FILA)
  await publicar(pub, FILA, Array.from({ length: TOTAL }, (_, i) => `msg-${i + 1}`))
  const a = {}
  const b = {}
  const inicio = Date.now()
  const chA = await consumidor(prefetch, a)
  await esperar(20) // A chega um pouco antes de B
  const chB = await consumidor(prefetch, b)
  while (a.feitas + b.feitas < TOTAL) await esperar(5)
  console.log(`  A: ${a.feitas} msgs (maximo ao mesmo tempo: ${a.picoEmVoo}) | B: ${b.feitas} msgs (maximo: ${b.picoEmVoo}) | total ${Date.now() - inicio}ms`)
  await chA.close()
  await chB.close()
}

titulo(`1. sem prefetch: ${TOTAL} msgs, A chega 20ms antes de B`)
await dividir(0) // esperado: A pega tudo

titulo('2. prefetch 1')
await dividir(1) // esperado: dividido, mas lento

titulo('3. prefetch 5')
await dividir(5) // esperado: dividido e rapido

titulo('4. consumidor esquece o ack (timeout de 2s)')
await limpar(pub, [FILA])
await pub.assertQueue(FILA, { arguments: { 'x-consumer-timeout': 2000 } })
await publicar(pub, FILA, ['msg-1'])
const esquecido = await conn.createChannel()
const fechou = new Promise(r => esquecido.on('error', e => r(e.message)))
const inicio = Date.now()
await esquecido.consume(FILA, msg => console.log(`  recebeu ${msg.content}, mas nunca vai dar ack`))
const erro = await fechou // o broker fecha o canal quando o tempo acaba
console.log(`  canal fechado depois de ${Date.now() - inicio}ms: ${erro}`)
console.log(`  mensagens de volta na fila: ${await contar(pub, FILA)}`)

await conn.close()
