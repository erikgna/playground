// Licao 06: como o publisher sabe se a mensagem chegou (publisher confirm).
import { conectar, esperar, titulo, limpar, contar } from './lib.js'

const EX = 'l06'
const FILA = 'l06'

const conn = await conectar()
const adm = await conn.createChannel()
await limpar(adm, [FILA], [EX])
await adm.assertExchange(EX, 'direct')

// Envia uma mensagem e devolve a resposta do broker: 'ack' (guardei) ou 'nack' (recusei).
const enviar = (ch, ex, rk, texto, opcoes = {}) =>
  new Promise(r => ch.publish(ex, rk, Buffer.from(texto), opcoes, err => r(err ? `nack (${err.message})` : 'ack')))
const confirmar = (ch, rk, texto, opcoes) => enviar(ch, EX, rk, texto, opcoes)

titulo('1. nenhuma fila recebe a mensagem')
const simples = await conn.createChannel() // canal sem confirmacao
console.log(`  canal comum: publish retornou ${simples.publish(EX, 'sem-rota', Buffer.from('a'))} e nada mais acontece`)
const conf = await conn.createConfirmChannel() // canal com confirmacao
// "return" = o broker avisa que nenhuma fila recebeu (so com mandatory: true).
conf.on('return', m => console.log(`  aviso 'return': ${m.content} devolvida, motivo=${m.fields.replyText}`))
console.log(`  com confirmacao, sem mandatory: ${await confirmar(conf, 'sem-rota', 'b')}  <- confirmada, mas jogada fora`)
console.log(`  com confirmacao, com mandatory: ${await confirmar(conf, 'sem-rota', 'c', { mandatory: true })}`)

titulo('2. fila cheia que recusa novas mensagens')
await adm.assertQueue(FILA, { arguments: { 'x-max-length': 2, 'x-overflow': 'reject-publish' } })
await adm.bindQueue(FILA, EX, 'pedido')
for (const t of ['p-1', 'p-2', 'p-3']) console.log(`  ${t}: ${await confirmar(conf, 'pedido', t)}`) // p-3 recebe nack
console.log(`  a fila tem ${await contar(adm, FILA)}`)
await adm.purgeQueue(FILA)

titulo('3. exchange que nao existe: o canal inteiro fecha')
const morre = await conn.createConfirmChannel()
morre.on('error', e => console.log(`  canal: ${e.message}`))
const pendentes = [
  confirmar(morre, 'x', 'ok-antes'),
  enviar(morre, 'nao-existe', 'x', 'z'), // este causa o erro
  confirmar(morre, 'x', 'ok-depois'),
]
console.log(`  respostas: ${(await Promise.all(pendentes)).join(' | ')}`)
try {
  morre.publish(EX, 'pedido', Buffer.from('mais uma'))
} catch (e) {
  console.log(`  enviar depois: ${e.constructor.name}: ${e.message.split('\n')[0]}`)
}

titulo('4. custo: 2000 mensagens, confirmando 1 por 1 x em lote x sem confirmar')
await adm.deleteQueue(FILA)
await adm.assertQueue(FILA)
await adm.bindQueue(FILA, EX, 'pedido')
const corpo = Buffer.from('x'.repeat(200))

let t = Date.now()
for (let i = 0; i < 2000; i++) {
  conf.publish(EX, 'pedido', corpo, { persistent: true })
  await conf.waitForConfirms() // espera cada uma
}
console.log(`  1 por 1:       ${Date.now() - t}ms`)
await adm.purgeQueue(FILA)

t = Date.now()
for (let lote = 0; lote < 20; lote++) {
  for (let i = 0; i < 100; i++) conf.publish(EX, 'pedido', corpo, { persistent: true })
  await conf.waitForConfirms() // espera a cada 100
}
console.log(`  lotes de 100:  ${Date.now() - t}ms`)
await adm.purgeQueue(FILA)

t = Date.now()
for (let i = 0; i < 2000; i++) simples.publish(EX, 'pedido', corpo, { persistent: true })
await esperar(0)
while (await contar(adm, FILA) < 2000) await esperar(5)
console.log(`  sem confirmar: ${Date.now() - t}ms  (sem nenhuma garantia)`)

await limpar(adm, [FILA], [EX])
await conn.close()
