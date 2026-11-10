// Licao 01: o que acontece com as mensagens quando o consumidor cai,
// e o que acontece quando o ack e usado do jeito errado.
import { fork } from 'node:child_process'
import { conectar, esperar, titulo, limpar, publicar, contar, esvaziar } from './lib.js'

const FILA = 'l01'

if (process.argv[2] === 'filho') {
  // Processo filho: um consumidor que "cai" na 2a mensagem.
  const noAck = process.argv[3] === 'auto' // true = ack automatico
  const conn = await conectar()
  const ch = await conn.createChannel()
  await ch.prefetch(1) // pega uma mensagem por vez
  let recebidas = 0
  await ch.consume(FILA, msg => {
    recebidas++
    console.log(`  [consumidor] recebeu ${msg.content} (numero ${msg.fields.deliveryTag})`)
    if (recebidas === 2) {
      console.log(`  [consumidor] CAIU processando ${msg.content}`)
      process.exit(1) // simula o programa quebrando
    }
    if (!noAck) ch.ack(msg) // "terminei, pode apagar"
  }, { noAck })
} else {
  const conn = await conectar()
  const ch = await conn.createConfirmChannel()

  // Envia 5 mensagens, roda o consumidor que cai e ve o que sobrou.
  const quedaDoConsumidor = async modo => {
    await limpar(ch, [FILA])
    await ch.assertQueue(FILA)
    await publicar(ch, FILA, ['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5'])
    await new Promise(r => fork(import.meta.filename, ['filho', modo]).on('exit', r))
    console.log(`  na fila depois da queda: ${await contar(ch, FILA)}`)
    for (const m of await esvaziar(ch, FILA)) console.log(`  sobrou ${m.content} (reentregue=${m.fields.redelivered})`)
  }

  titulo('1. ack automatico: consumidor cai na 2a mensagem')
  await quedaDoConsumidor('auto') // esperado: fila vazia, mensagens perdidas

  titulo('2. ack manual: consumidor cai na 2a mensagem')
  await quedaDoConsumidor('manual') // esperado: 4 mensagens continuam na fila

  titulo('3. ack duas vezes na mesma mensagem')
  await limpar(ch, [FILA])
  await ch.assertQueue(FILA)
  await publicar(ch, FILA, ['msg-1', 'msg-2'])
  const c3 = await conn.createChannel()
  c3.on('error', e => console.log(`  o broker fechou o canal: ${e.message}`))
  const a = await c3.get(FILA)
  const b = await c3.get(FILA)
  console.log(`  pegou ${a.content} (numero ${a.fields.deliveryTag}) e ${b.content} (numero ${b.fields.deliveryTag}), sem ack ainda`)
  c3.ack(a)
  c3.ack(a) // erro: o JS nao reclama, mas o broker fecha o canal
  console.log('  ack duas vezes: o codigo nao deu erro (o ack nao espera resposta)')
  await esperar(300)
  for (const m of await esvaziar(ch, FILA)) console.log(`  voltou para a fila: ${m.content} (reentregue=${m.fields.redelivered})`)

  titulo('4. ack no canal errado (o numero da mensagem e por canal)')
  await publicar(ch, FILA, ['pedido-A', 'pedido-B'])
  const c1 = await conn.createChannel()
  const c2 = await conn.createChannel()
  const ma = await c1.get(FILA) // pedido-A e o numero 1 no canal c1
  const mb = await c2.get(FILA) // pedido-B e o numero 1 no canal c2
  console.log(`  c1 pegou ${ma.content} (numero ${ma.fields.deliveryTag}), c2 pegou ${mb.content} (numero ${mb.fields.deliveryTag})`)
  c2.ack(ma) // erro: ack de pedido-A no canal c2
  console.log(`  ack de ${ma.content} no c2 -> o broker confirma o numero 1 do c2, que e ${mb.content}`)
  await c1.close()
  await c2.close()
  for (const m of await esvaziar(ch, FILA)) console.log(`  depois de fechar os canais, na fila: ${m.content}`)
  console.log('  pedido-A voltou (nunca teve ack). pedido-B sumiu sem ser processado.')

  await conn.close()
}
