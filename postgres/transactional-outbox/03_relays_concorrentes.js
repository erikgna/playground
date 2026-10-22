import { abrir, resetar, titulo, esvaziar, drenar, relay, duplicatas, esperar } from './lib.js'

const { db, conn, ch, fechar } = await abrir()

const EVENTOS = 2000
const RELAYS = 4

const popular = async () => {
  await resetar(db, ch)
  await db.query('SELECT criar_pedido(g, 10) FROM generate_series(1, $1) g', [EVENTOS])
}

const drenarContando = async (canal, modo) => {
  const r = { publicados: 0, deadlocks: 0 }
  for (;;) {
    try {
      const n = await relay(db, canal, { modo, lote: 50 })
      if (n === 0) return r
      r.publicados += n
    } catch (e) {
      if (e.code !== '40P01') throw e
      r.deadlocks++
    }
  }
}

const corrida = async modo => {
  await popular()
  const canais = await Promise.all(Array.from({ length: RELAYS }, () => conn.createConfirmChannel()))
  const t = Date.now()
  const porRelay = await Promise.all(canais.map(c => drenarContando(c, modo)))
  const ms = Date.now() - t
  await Promise.all(canais.map(c => c.close()))
  const msgs = await esvaziar(ch)
  console.log(`  ${modo.padEnd(8)} ${String(ms).padStart(5)}ms | por relay: ${porRelay.map(r => r.publicados).join('/')} | deadlocks: ${porRelay.reduce((t, r) => t + r.deadlocks, 0)} | na fila: ${msgs.length} | ids duplicados: ${duplicatas(msgs)}`)
}

titulo(`1. ${RELAYS} relays drenando ${EVENTOS} eventos ao mesmo tempo`)
for (const modo of ['livre', 'travado', 'pulando']) await corrida(modo)
console.log('  livre:   todos leem as mesmas linhas pendentes e todos publicam. Os UPDATEs de lotes')
console.log('           sobrepostos travam linhas em ordens diferentes: deadlock, rollback, republica')
console.log('  travado: FOR UPDATE serializa. Quem espera rele cada linha liberada, ve publicado_em')
console.log('           preenchido e descarta. Persegue os lotes do outro relay ate o fim: trabalho zero')
console.log('  pulando: FOR UPDATE SKIP LOCKED: cada relay pega um lote diferente')

const ordem = async modo => {
  await resetar(db, ch)
  await db.query('SELECT criar_pedido(1, 100)')
  await db.query('SELECT pagar_pedido(1)')
  const lento = await conn.createConfirmChannel()
  const rapido = await conn.createConfirmChannel()
  const a = relay(db, lento, { modo, lote: 1, antesDoPublish: () => esperar(300) })
  await esperar(50)
  const b = relay(db, rapido, { modo, lote: 1 })
  const publicados = await Promise.all([a, b])
  await drenar(db, ch, { modo })
  const msgs = await esvaziar(ch)
  console.log(`  ${modo.padEnd(8)} relay lento/rapido: ${publicados.join('/')} | ordem na fila: ${msgs.map(m => m.tipo).join(' -> ')}`)
  await lento.close()
  await rapido.close()
}

titulo('2. ordem por agregado: criado e pago do MESMO pedido, dois relays')
await ordem('pulando')
await ordem('ordenado')
console.log('  pulando:  o relay rapido pula o "criado" travado e publica o "pago" antes')
console.log('  ordenado: so pega o evento mais antigo pendente de cada pedido')

await fechar()
