import { fork } from 'node:child_process'
import { conectar, esperar, titulo, limpar, publicar, contar, esvaziar } from './lib.js'

const FILA = 'l01'

if (process.argv[2] === 'filho') {
  const noAck = process.argv[3] === 'auto'
  const conn = await conectar()
  const ch = await conn.createChannel()
  await ch.prefetch(1)
  let recebidas = 0
  await ch.consume(FILA, msg => {
    recebidas++
    console.log(`  [consumidor] recebeu ${msg.content} (tag ${msg.fields.deliveryTag})`)
    if (recebidas === 2) {
      console.log(`  [consumidor] CAIU processando ${msg.content}`)
      process.exit(1)
    }
    if (!noAck) ch.ack(msg)
  }, { noAck })
} else {
  const conn = await conectar()
  const ch = await conn.createConfirmChannel()

  const quedaDoConsumidor = async modo => {
    await limpar(ch, [FILA])
    await ch.assertQueue(FILA)
    await publicar(ch, FILA, ['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5'])
    await new Promise(r => fork(import.meta.filename, ['filho', modo]).on('exit', r))
    console.log(`  na fila depois da queda: ${await contar(ch, FILA)}`)
    for (const m of await esvaziar(ch, FILA)) console.log(`  sobrou ${m.content} redelivered=${m.fields.redelivered}`)
  }

  titulo('1. autoAck (noAck: true): consumidor cai na 2a mensagem')
  await quedaDoConsumidor('auto')

  titulo('2. ack manual, prefetch 1: consumidor cai na 2a mensagem')
  await quedaDoConsumidor('manual')

  titulo('3. ack duas vezes na mesma mensagem')
  await limpar(ch, [FILA])
  await ch.assertQueue(FILA)
  await publicar(ch, FILA, ['msg-1', 'msg-2'])
  const c3 = await conn.createChannel()
  c3.on('error', e => console.log(`  canal fechado pelo broker: ${e.message}`))
  const a = await c3.get(FILA)
  const b = await c3.get(FILA)
  console.log(`  pegou ${a.content} (tag ${a.fields.deliveryTag}) e ${b.content} (tag ${b.fields.deliveryTag}), sem ack ainda`)
  c3.ack(a)
  c3.ack(a)
  console.log('  c3.ack(a) duas vezes: nenhuma excecao no JS, ack e fire-and-forget')
  await esperar(300)
  for (const m of await esvaziar(ch, FILA)) console.log(`  voltou para a fila: ${m.content} redelivered=${m.fields.redelivered}`)

  titulo('4. ack no canal errado (delivery tag e por canal)')
  await publicar(ch, FILA, ['pedido-A', 'pedido-B'])
  const c1 = await conn.createChannel()
  const c2 = await conn.createChannel()
  const ma = await c1.get(FILA)
  const mb = await c2.get(FILA)
  console.log(`  c1 pegou ${ma.content} (tag ${ma.fields.deliveryTag}), c2 pegou ${mb.content} (tag ${mb.fields.deliveryTag})`)
  c2.ack(ma)
  console.log(`  c2.ack(${ma.content}) -> broker confirma a tag 1 DO c2, que e ${mb.content}`)
  await c1.close()
  await c2.close()
  for (const m of await esvaziar(ch, FILA)) console.log(`  depois de fechar os canais, na fila: ${m.content}`)
  console.log('  pedido-A voltou (nunca teve ack). pedido-B sumiu sem ser processado.')

  await conn.close()
}
