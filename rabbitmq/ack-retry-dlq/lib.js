import amqp from 'amqplib'

export const conectar = () => amqp.connect('amqp://guest:guest@localhost:5673')

export const esperar = ms => new Promise(r => setTimeout(r, ms))

export const titulo = t => console.log(`\n=== ${t} ===`)

export async function limpar(ch, filas, exchanges = []) {
  for (const f of filas) await ch.deleteQueue(f)
  for (const e of exchanges) await ch.deleteExchange(e)
}

export async function publicar(ch, fila, textos, opcoes = {}) {
  for (const t of textos) ch.sendToQueue(fila, Buffer.from(t), opcoes)
  await ch.waitForConfirms()
}

export async function contar(ch, fila) {
  return (await ch.checkQueue(fila)).messageCount
}

export async function esvaziar(ch, fila) {
  const lidas = []
  let m
  while ((m = await ch.get(fila, { noAck: true }))) lidas.push(m)
  return lidas
}

