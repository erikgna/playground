import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'

const servidor = createServer((req, res) => res.end('ok')).listen(3000, () => console.log('ouvindo pid', process.pid))

if (process.env.HANDLER) {
  process.on('SIGTERM', () => {
    console.log('SIGTERM recebido')
    setTimeout(() => {
      writeFileSync('/tmp/terminou', 'ok')
      servidor.close(() => process.exit(0))
    }, Number(process.env.LIMPEZA_MS ?? 0))
  })
}
