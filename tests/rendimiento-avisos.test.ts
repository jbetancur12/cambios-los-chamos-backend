import { describe, before, beforeEach, afterEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { DI } from '@/di'
import { Giro, GiroStatus } from '@/entities/Giro'
import { User, UserRole } from '@/entities/User'
import { UserFcmToken } from '@/entities/UserFcmToken'
import { MAX_TOKENS_PER_USER } from '@/lib/notification_sender'
import { giroService } from '@/services/GiroService'
import { notificationService } from '@/services/NotificationService'
import { setupTestDb, resetTestDb, closeTestDb, dbTest } from './helpers/db'
import {
  createAdmin,
  createBank,
  createMinorista,
  createRate,
  createTransferencista,
  createUser,
  giroInput,
} from './helpers/factories'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const firebase = require('firebase-admin')

type Envio = { tokens: string[]; data: Record<string, string> }

/** Sustituye Firebase: registra cada envío y responde con lo que devuelva `alEnviar`. */
const simularFirebase = (alEnviar: (message: Envio) => Promise<void> = async () => undefined) => {
  const envios: Envio[] = []
  Object.defineProperty(firebase, 'messaging', {
    configurable: true,
    writable: true,
    value: () => ({
      sendEachForMulticast: async (message: Envio) => {
        envios.push(message)
        await alEnviar(message)
        return { responses: message.tokens.map(() => ({ success: true })), successCount: 1, failureCount: 0 }
      },
    }),
  })
  return envios
}

const esperar = async (condicion: () => boolean) => {
  for (let i = 0; i < 100 && !condicion(); i++) await new Promise((r) => setTimeout(r, 20))
  assert.ok(condicion(), 'no se cumplió a tiempo')
}

const guardarTokens = async (user: User, cantidad: number) => {
  const base = Date.now() - 1_000_000
  await DI.orm.em.fork().insertMany(
    UserFcmToken,
    Array.from({ length: cantidad }, (_, i) => ({
      fcmToken: `${user.id}-${i}`,
      user: user.id,
      createdAt: new Date(base + i * 1000),
      updatedAt: new Date(base + i * 1000),
    })) as never
  )
}

const tokensDe = (user: User) =>
  DI.orm.em.fork().find(UserFcmToken, { user: user.id }, { orderBy: { updatedAt: 'DESC', id: 'DESC' } })

describe('Avisos: no frenan los giros y los tokens no se acumulan', () => {
  before(setupTestDb)
  beforeEach(resetTestDb)
  afterEach(() => {
    delete firebase.messaging
  })
  after(closeTestDb)

  const mundo = async () => {
    const admin = await createAdmin()
    const bank = await createBank()
    const rate = await createRate(admin)
    const transferencista = await createTransferencista()
    const { minorista, user } = await createMinorista()
    await guardarTokens(transferencista.user, 1)
    return { admin, transferencista, user, input: giroInput(bank, rate, { minoristaId: minorista.id }) }
  }

  dbTest('crear un giro no espera a Firebase y el aviso sale con el giro ya guardado', async () => {
    const w = await mundo()
    let liberar = () => {}
    const bloqueo = new Promise<void>((resolve) => (liberar = resolve))
    let visible: Giro | null = null
    const envios = simularFirebase(async (message) => {
      visible = await DI.orm.em.fork().findOne(Giro, { id: message.data.giro_id })
      await bloqueo
    })

    const giro = await giroService.createGiro(w.input, w.user)

    assert.ok(!('error' in giro))
    await esperar(() => visible !== null)
    assert.equal(envios.length, 1)
    assert.equal(envios[0].data.giro_id, giro.id)
    liberar()
  })

  dbTest('si Firebase falla, el giro queda creado', async () => {
    const w = await mundo()
    const envios = simularFirebase(async () => {
      throw new Error('Firebase no responde')
    })

    const giro = await giroService.createGiro(w.input, w.user)

    assert.ok(!('error' in giro))
    await esperar(() => envios.length === 1)
    assert.equal(await DI.orm.em.fork().count(Giro, { id: giro.id }), 1)
  })

  dbTest('un giro rechazado no avisa a nadie', async () => {
    const w = await mundo()
    const envios = simularFirebase()

    const result = await giroService.createGiro({ ...w.input, amountInput: 99_000_000 }, w.user)

    assert.ok('error' in result)
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(envios.length, 0)
  })

  dbTest('devolver un giro avisa al minorista con la devolución ya guardada', async () => {
    const w = await mundo()
    await guardarTokens(w.user, 1)
    const estados: (GiroStatus | undefined)[] = []
    simularFirebase(async (message) => {
      const id = message.data.giroId
      if (id) estados.push((await DI.orm.em.fork().findOne(Giro, { id }))?.status)
    })
    const giro = await giroService.createGiro(w.input, w.user)
    assert.ok(!('error' in giro))

    const devuelto = await giroService.returnGiro(giro.id, 'datos errados', w.admin)

    assert.ok(!('error' in devuelto))
    await esperar(() => estados.length === 1)
    assert.deepEqual(estados, [GiroStatus.DEVUELTO])
  })

  dbTest('a un usuario con más de 500 tokens se le envía solo a los más recientes', async () => {
    const user = await createUser(UserRole.MINORISTA)
    await guardarTokens(user, 600)
    const envios = simularFirebase()

    await notificationService.sendNotificationToUser(user.id, 'Título', 'Cuerpo')

    assert.equal(envios.length, 1)
    assert.equal(envios[0].tokens.length, MAX_TOKENS_PER_USER)
    assert.equal(envios[0].tokens[0], `${user.id}-599`)
  })

  dbTest('al registrar un token se borran los antiguos de ese usuario y no los de otros', async () => {
    const user = await createUser(UserRole.MINORISTA)
    const otro = await createUser(UserRole.MINORISTA)
    await guardarTokens(user, 60)
    await guardarTokens(otro, 30)

    await notificationService.saveOrUpdateFcmToken(user.id, 'token-nuevo')

    const tokens = await tokensDe(user)
    assert.equal(tokens.length, MAX_TOKENS_PER_USER)
    assert.equal(tokens[0].fcmToken, 'token-nuevo')
    assert.equal(tokens.at(-1)?.fcmToken, `${user.id}-${60 - (MAX_TOKENS_PER_USER - 1)}`)
    assert.equal((await tokensDe(otro)).length, 30)
  })

  dbTest('volver a registrar un token renueva su fecha y no lo duplica', async () => {
    const user = await createUser(UserRole.MINORISTA)
    await guardarTokens(user, 3)
    const viejo = `${user.id}-0`

    await notificationService.saveOrUpdateFcmToken(user.id, viejo)

    const tokens = await tokensDe(user)
    assert.equal(tokens.length, 3)
    assert.equal(tokens[0].fcmToken, viejo)
  })

  dbTest('un token que pasa a otro usuario deja de avisar al anterior', async () => {
    const anterior = await createUser(UserRole.MINORISTA)
    const nuevo = await createUser(UserRole.MINORISTA)
    await notificationService.saveOrUpdateFcmToken(anterior.id, 'mismo-telefono')

    await notificationService.saveOrUpdateFcmToken(nuevo.id, 'mismo-telefono')

    assert.equal((await tokensDe(anterior)).length, 0)
    assert.equal((await tokensDe(nuevo)).length, 1)
  })
})
