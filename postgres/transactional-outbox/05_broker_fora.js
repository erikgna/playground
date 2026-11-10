// 05 - RabbitMQ fora do ar (congelado com "docker pause").
// O app continua funcionando. Quando a fila volta, o relay envia tudo.

import { execFileSync } from 'node:child_process'
import { abrir, resetar, titulo, esvaziar, consumir, drenar, pendentes, um, esperar } from './lib.js'

const docker = (...args) => execFileSync('docker', args)

const { db, ch, fechar } = await abrir()

titulo('1. broker congelado (docker pause): o relay espera confirm que nao vem')
await resetar(db, ch)
for (const id of [1, 2, 3]) await db.query('SELECT criar_pedido($1, 100)', [id])
docker('pause', 'rmq-outbox')
const t = Date.now()
try {
  await drenar(db, ch, { timeoutMs: 1500 })
} catch (e) {
  console.log(`  relay: ${e.message} (${Date.now() - t}ms), ROLLBACK`)
}
console.log(`  pendentes na outbox: ${await pendentes(db)}`)

titulo('2. com o broker fora, a aplicacao continua aceitando pedidos')
const t2 = Date.now()
for (const id of [4, 5]) await db.query('SELECT criar_pedido($1, 100)', [id])
console.log(`  criar_pedido(4) e (5) em ${Date.now() - t2}ms | pendentes: ${await pendentes(db)}`)
console.log('  -> a escrita depende so do Postgres. O broker virou dependencia ASSINCRONA.')

titulo('3. broker volta: relay drena o acumulado')
docker('unpause', 'rmq-outbox')
await esperar(500)
console.log(`  relay publicou ${await drenar(db, ch)} | pendentes: ${await pendentes(db)}`)
const msgs = await esvaziar(ch)
console.log(`  fila: ${msgs.length} mensagens [${msgs.map(m => m.id)}] para 5 eventos`)
console.log('  -> os 3 publishes do "timeout" estavam no buffer TCP. O broker processou ao voltar.')
console.log('     Timeout nao e falha, e "nao sei". O relay republicou e duplicou.')
console.log(`  consumidor: ${JSON.stringify(await consumir(db, msgs))}`)
console.log(`  efeitos: ${(await um(db, 'SELECT count(*)::int AS n FROM efeitos')).n}`)

await fechar()
