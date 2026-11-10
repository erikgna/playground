// Funcoes de apoio usadas por todas as licoes.
import amqp from 'amqplib'

// Conecta no RabbitMQ que roda no Docker.
export const conectar = () => amqp.connect('amqp://guest:guest@localhost:5673')

// Pausa por alguns milissegundos.
export const esperar = ms => new Promise(r => setTimeout(r, ms))

// Imprime um titulo para separar cada teste.
export const titulo = t => console.log(`\n=== ${t} ===`)

// Apaga filas e exchanges para comecar do zero.
export async function limpar(ch, filas, exchanges = []) {
  for (const f of filas) await ch.deleteQueue(f)
  for (const e of exchanges) await ch.deleteExchange(e)
}

// Envia varias mensagens e espera o broker confirmar que guardou.
export async function publicar(ch, fila, textos, opcoes = {}) {
  for (const t of textos) ch.sendToQueue(fila, Buffer.from(t), opcoes)
  await ch.waitForConfirms()
}

// Quantas mensagens estao esperando na fila.
export async function contar(ch, fila) {
  return (await ch.checkQueue(fila)).messageCount
}

// Tira todas as mensagens da fila e devolve numa lista.
export async function esvaziar(ch, fila) {
  const lidas = []
  let m
  while ((m = await ch.get(fila, { noAck: true }))) lidas.push(m)
  return lidas
}
