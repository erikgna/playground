import { conectar, esperar, titulo, limpar, contar } from './lib.js'

const EX = 'l06'
const FILA = 'l06'

const conn = await conectar()
const adm = await conn.createChannel()
await limpar(adm, [FILA], [EX])
await adm.assertExchange(EX, 'direct')

const confirmar = (ch, rk, texto, opcoes = {}) =>
  new Promise(r => ch.publish(EX, rk, Buffer.from(texto), opcoes, err => r(err ? `nack (${err.message})` : 'ack')))

titulo('1. exchange sem nenhuma fila ligada (rota inexistente)')
const simples = await conn.createChannel()
console.log(`  canal comum: publish retornou ${simples.publish(EX, 'sem-rota', Buffer.from('a'))} e nada mais acontece`)
const conf = await conn.createConfirmChannel()
conf.on('return', m => console.log(`  evento 'return': ${m.content} devolvida, replyText=${m.fields.replyText}`))
console.log(`  confirm channel, sem mandatory: ${await confirmar(conf, 'sem-rota', 'b')}  <- confirmada e descartada`)
console.log(`  confirm channel, mandatory:     ${await confirmar(conf, 'sem-rota', 'c', { mandatory: true })}`)

titulo('2. fila cheia com x-overflow reject-publish')
await adm.assertQueue(FILA, { arguments: { 'x-max-length': 2, 'x-overflow': 'reject-publish' } })
await adm.bindQueue(FILA, EX, 'pedido')
for (const t of ['p-1', 'p-2', 'p-3']) console.log(`  ${t}: ${await confirmar(conf, 'pedido', t)}`)
console.log(`  fila tem ${await contar(adm, FILA)}`)
await adm.purgeQueue(FILA)

titulo('3. exchange que nao existe: o canal inteiro morre')
const morre = await conn.createConfirmChannel()
morre.on('error', e => console.log(`  canal: ${e.message}`))
const pendentes = [confirmar(morre, 'x', 'ok-antes'), new Promise(r => morre.publish('nao-existe', 'x', Buffer.from('z'), {}, err => r(err ? `nack (${err.message})` : 'ack'))), confirmar(morre, 'x', 'ok-depois')]
console.log(`  confirms: ${(await Promise.all(pendentes)).join(' | ')}`)
try {
  morre.publish(EX, 'pedido', Buffer.from('mais uma'))
} catch (e) {
  console.log(`  publish depois: ${e.constructor.name}: ${e.message.split('\n')[0]}`)
}

titulo('4. custo: 2000 msgs persistentes, esperando confirm de 1 em 1 vs em lote')
await adm.deleteQueue(FILA)
await adm.assertQueue(FILA)
await adm.bindQueue(FILA, EX, 'pedido')
const corpo = Buffer.from('x'.repeat(200))
let t = Date.now()
for (let i = 0; i < 2000; i++) {
  conf.publish(EX, 'pedido', corpo, { persistent: true })
  await conf.waitForConfirms()
}
console.log(`  1 em 1:      ${Date.now() - t}ms`)
await adm.purgeQueue(FILA)
t = Date.now()
for (let lote = 0; lote < 20; lote++) {
  for (let i = 0; i < 100; i++) conf.publish(EX, 'pedido', corpo, { persistent: true })
  await conf.waitForConfirms()
}
console.log(`  lotes de 100: ${Date.now() - t}ms`)
await adm.purgeQueue(FILA)
t = Date.now()
for (let i = 0; i < 2000; i++) simples.publish(EX, 'pedido', corpo, { persistent: true })
await esperar(0)
while (await contar(adm, FILA) < 2000) await esperar(5)
console.log(`  sem confirm:  ${Date.now() - t}ms  (e nenhuma garantia)`)

await limpar(adm, [FILA], [EX])
await conn.close()
