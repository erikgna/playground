import { readFileSync } from 'node:fs'
import { banco, log } from './lib.js'

const SCHEMA = readFileSync(new URL('./sql/01_schema.sql', import.meta.url), 'utf8')
const db = banco()
const c = await db.connect()
try {
  await c.query('SELECT pg_advisory_lock(7001)')
  await c.query(SCHEMA)
  await c.query('SELECT pg_advisory_unlock(7001)')
  log('migrado')
} finally {
  c.release()
  await db.end()
}
