// Servidor de teste para o experimento 02: mostra se o programa recebe o aviso de parada.

import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'

const servidor = createServer((req, res) => res.end('ok')).listen(3000, () => console.log('ouvindo pid', process.pid))

// Com HANDLER ligado, o programa "ouve" o SIGTERM, leva LIMPEZA_MS para arrumar tudo
// e grava /tmp/terminou para provar que terminou a limpeza.
if (process.env.HANDLER) {
  process.on('SIGTERM', () => {
    console.log('SIGTERM recebido')
    setTimeout(() => {
      writeFileSync('/tmp/terminou', 'ok')
      servidor.close(() => process.exit(0))
    }, Number(process.env.LIMPEZA_MS ?? 0))
  })
}
