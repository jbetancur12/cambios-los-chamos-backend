import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { findInsecureDefaults, warnInsecureDefaults } from '@/lib/insecureDefaults'

const logger = () => {
  const messages: string[] = []
  return { messages, error: (message: string) => void messages.push(message) }
}

describe('warnInsecureDefaults', () => {
  it('no avisa fuera de produccion', () => {
    const log = logger()
    assert.deepEqual(warnInsecureDefaults({ NODE_ENV: 'development' }, log), [])
    assert.equal(log.messages.length, 0)
  })

  it('en produccion avisa de cada variable faltante, sin imprimir valores', () => {
    const log = logger()
    const env = { NODE_ENV: 'production', DB_PASSWORD: 'secreto-db', SUPERADMIN_PASSWORD: 'secreto-admin' }
    const missing = warnInsecureDefaults(env, log)
    assert.deepEqual(missing, ['RABBITMQ_PASSWORD', 'WHATSAPP_WEBHOOK_VERIFY_TOKEN', 'MINIO_SECRET_KEY'])
    assert.equal(log.messages.length, 3)
    assert.ok(log.messages.every((m) => !m.includes('secreto')))
  })

  it('no avisa si todas estan definidas', () => {
    const log = logger()
    const env = {
      NODE_ENV: 'production',
      DB_PASSWORD: 'a',
      SUPERADMIN_PASSWORD: 'b',
      RABBITMQ_PASSWORD: 'c',
      WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'd',
      MINIO_SECRET_KEY: 'e',
    }
    assert.deepEqual(warnInsecureDefaults(env, log), [])
  })

  it('DB_PASSWORD no se exige si hay DATABASE_URL', () => {
    assert.ok(!findInsecureDefaults({ DATABASE_URL: 'postgres://x' }).includes('DB_PASSWORD'))
    assert.ok(findInsecureDefaults({}).includes('DB_PASSWORD'))
  })
})
