import { describe, before, beforeEach, after, mock } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { Server as SocketIOServer } from 'socket.io'
import { io as connectClient, type Socket } from 'socket.io-client'
import jwt from 'jsonwebtoken'
import { SECRET_KEY } from '@/settings'
import { Giro } from '@/entities/Giro'
import type { User } from '@/entities/User'
import { generateAccessToken } from '@/lib/tokenUtils'
import { revokeToken } from '@/lib/revokedTokens'
import { giroService } from '@/services/GiroService'
import { transferencistaService } from '@/services/TransferencistaService'
import { whatsAppNotificationService } from '@/services/WhatsAppNotificationService'
import { GiroSocketManager, setGiroSocketManager } from '@/websocket'
import { setupTestDb, resetTestDb, closeTestDb, dbTest } from './helpers/db'
import { startTestApp, type TestApp } from './helpers/http'
import {
  createAdmin,
  createAssignmentTracker,
  createBank,
  createMinorista,
  createRate,
  createTransferencista,
  giroInput,
} from './helpers/factories'

interface Recibido {
  evento: string
  datos: { giro?: Record<string, unknown>; giroId?: string }
}

describe('Tiempo real: giros por salas con sesión verificada', () => {
  let app: TestApp
  let httpServer: http.Server
  let io: SocketIOServer
  let url: string
  const clientes: Socket[] = []

  before(async () => {
    mock.method(whatsAppNotificationService, 'notifyGiroCompleted', async () => undefined)
    await setupTestDb()
    app = await startTestApp()
    httpServer = http.createServer()
    io = new SocketIOServer(httpServer)
    setGiroSocketManager(new GiroSocketManager(io))
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`
  })
  beforeEach(resetTestDb)
  after(async () => {
    mock.restoreAll()
    clientes.forEach((c) => c.close())
    await io.close()
    await app.close()
    await closeTestDb()
  })

  const tokenDe = (u: User) => generateAccessToken({ email: u.email, id: u.id, role: u.role })

  /** Conecta con el token dado y guarda todo lo que llegue. Resuelve cuando conecta o es rechazado. */
  const conectar = (auth?: { token?: string }, extra: { cookie?: string } = {}) =>
    new Promise<{ socket: Socket; recibidos: Recibido[]; error?: string }>((resolve) => {
      const socket = connectClient(url, {
        auth,
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: extra.cookie ? { cookie: extra.cookie } : undefined,
      })
      clientes.push(socket)
      const recibidos: Recibido[] = []
      socket.onAny((evento, datos) => recibidos.push({ evento, datos }))
      socket.on('connect', () => resolve({ socket, recibidos }))
      socket.on('connect_error', (err) => resolve({ socket, recibidos, error: err.message }))
    })

  const comoUsuario = (u: User) => conectar({ token: tokenDe(u) })
  const pausa = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms))
  const eventos = (r: Recibido[], nombre: string) => r.filter((x) => x.evento === nombre)

  /** Un admin, dos minoristas, tres transferencistas (T1 disponible) y un giro de M1 asignado a T1. */
  const escenario = async () => {
    const admin = await createAdmin()
    const bank = await createBank()
    const rate = await createRate(admin)
    await createAssignmentTracker()
    const t1 = await createTransferencista()
    const m1 = await createMinorista()
    // El giro se crea cuando T1 es el único disponible, así que le toca a T1
    const result = await giroService.createGiro(
      giroInput(bank, rate, { amountBs: 1_000, minoristaId: m1.minorista.id }),
      m1.user
    )
    const m2 = await createMinorista()
    const t2 = await createTransferencista()
    const t3 = await createTransferencista()
    assert.ok(!('error' in result), `error inesperado: ${JSON.stringify(result)}`)
    const giro = result as Giro
    assert.equal(giro.transferencista?.id, t1.transferencista.id, 'el giro quedó asignado a T1')
    return { admin, bank, rate, t1, t2, t3, m1, m2, giro }
  }

  describe('quién puede conectarse', () => {
    dbTest('sin token se rechaza la conexión', async () => {
      const { error } = await conectar()
      assert.equal(error, 'UNAUTHORIZED')
    })

    dbTest('con un token falso, vencido o de otra clave se rechaza', async () => {
      const w = await escenario()
      const datos = { email: w.admin.email, id: w.admin.id, role: w.admin.role }
      const vencido = jwt.sign(datos, SECRET_KEY, { expiresIn: -10 })
      const deOtraClave = jwt.sign(datos, 'una-clave-que-no-es-la-del-servidor')

      for (const token of ['basura', vencido, deOtraClave]) {
        assert.equal((await conectar({ token })).error, 'UNAUTHORIZED')
      }
    })

    dbTest('con el token de un usuario archivado o inexistente se rechaza', async () => {
      const w = await escenario()
      w.t2.user.deletedAt = new Date()
      const { DI } = await import('@/di')
      await DI.em.flush()

      assert.equal((await comoUsuario(w.t2.user)).error, 'UNAUTHORIZED')
      const fantasma = generateAccessToken({ email: 'no-existe@test.local', id: 'x', role: 'ADMIN' })
      assert.equal((await conectar({ token: fantasma })).error, 'UNAUTHORIZED')
    })

    dbTest('con un token cerrado con logout se rechaza', async () => {
      const w = await escenario()
      const token = tokenDe(w.admin)
      assert.equal((await conectar({ token })).error, undefined)

      await revokeToken(token)

      assert.equal((await conectar({ token })).error, 'UNAUTHORIZED')
    })

    dbTest('también sirve la cookie de sesión', async () => {
      const w = await escenario()
      const { error } = await conectar(undefined, { cookie: `accessToken=${tokenDe(w.admin)}` })
      assert.equal(error, undefined)
    })

    dbTest('decir otra identidad al conectar no sirve: manda la del token', async () => {
      const w = await escenario()
      const impostor = await comoUsuario(w.m2.user)
      // Se hace pasar por admin y por el dueño del giro
      impostor.socket.emit('user:connected', {
        userId: w.admin.id,
        role: 'SUPER_ADMIN',
        minoristaId: w.m1.minorista.id,
        transferencistaId: w.t1.transferencista.id,
      })
      await pausa(100)

      const { giroSocketManager } = await import('@/websocket')
      giroSocketManager.broadcastGiroUpdated(w.giro, 'status')
      await pausa()

      assert.equal(impostor.recibidos.length, 0)
    })
  })

  describe('quién se entera de un giro nuevo, de un cambio de estado y de uno eliminado', () => {
    dbTest('un giro nuevo lo ven los admins, su minorista y su transferencista, y nadie más', async () => {
      const w = await escenario()
      const [admin, m1, m2, t1, t2] = await Promise.all(
        [w.admin, w.m1.user, w.m2.user, w.t1.user, w.t2.user].map(comoUsuario)
      )
      const { giroSocketManager } = await import('@/websocket')

      giroSocketManager.broadcastGiroCreated(w.giro)
      await pausa()

      for (const quien of [admin, m1, t1]) assert.equal(eventos(quien.recibidos, 'giro:created').length, 1)
      for (const quien of [m2, t2]) assert.equal(quien.recibidos.length, 0, 'un ajeno no recibe nada')
    })

    dbTest('un super admin también lo ve', async () => {
      const w = await escenario()
      const { createUser } = await import('./helpers/factories')
      const { UserRole } = await import('@/entities/User')
      const superAdmin = await createUser(UserRole.SUPER_ADMIN)
      const sa = await comoUsuario(superAdmin)
      const { giroSocketManager } = await import('@/websocket')

      giroSocketManager.broadcastGiroCreated(w.giro)
      await pausa()

      assert.equal(eventos(sa.recibidos, 'giro:created').length, 1)
    })

    dbTest('al pasar a procesando, ejecutarse o devolverse llega a los tres, no a ajenos', async () => {
      const w = await escenario()
      const [admin, m1, t1, t2] = await Promise.all([w.admin, w.m1.user, w.t1.user, w.t2.user].map(comoUsuario))
      const { giroSocketManager } = await import('@/websocket')

      giroSocketManager.broadcastGiroProcessing(w.giro)
      giroSocketManager.broadcastGiroExecuted(w.giro)
      giroSocketManager.broadcastGiroReturned(w.giro, 'dato malo')
      await pausa()

      for (const quien of [admin, m1, t1]) {
        assert.deepEqual(
          quien.recibidos.map((r) => r.evento).sort(),
          ['giro:executed', 'giro:processing', 'giro:returned']
        )
      }
      assert.equal(t2.recibidos.length, 0)
      assert.equal(eventos(admin.recibidos, 'giro:returned')[0].datos.giro?.id, w.giro.id)
    })

    dbTest('al eliminar un giro lo saben los admins, su minorista y su transferencista', async () => {
      const w = await escenario()
      const [admin, m1, m2, t1, t2] = await Promise.all(
        [w.admin, w.m1.user, w.m2.user, w.t1.user, w.t2.user].map(comoUsuario)
      )

      const res = await app.request('DELETE', `/giro/${w.giro.id}`, { as: w.m1.user })

      assert.equal(res.status, 200)
      await pausa()
      for (const quien of [admin, m1, t1]) {
        assert.equal(eventos(quien.recibidos, 'giro:deleted')[0]?.datos.giroId, w.giro.id)
      }
      for (const quien of [m2, t2]) assert.equal(quien.recibidos.length, 0)
    })
  })

  describe('reasignaciones', () => {
    dbTest('al reasignar, lo ven el nuevo transferencista, el anterior, los admins y el minorista', async () => {
      const w = await escenario()
      const [admin, m1, m2, t1, t2, t3] = await Promise.all(
        [w.admin, w.m1.user, w.m2.user, w.t1.user, w.t2.user, w.t3.user].map(comoUsuario)
      )

      const res = await app.request('POST', `/giro/${w.giro.id}/reassign`, {
        as: w.admin,
        body: { newTransferencistaId: w.t2.transferencista.id },
      })

      assert.equal(res.status, 200)
      await pausa()
      for (const quien of [admin, m1, t1, t2]) {
        const llegaron = eventos(quien.recibidos, 'giro:assigned')
        assert.equal(llegaron.length, 1)
        assert.equal(
          (llegaron[0].datos.giro?.transferencista as { id: string }).id,
          w.t2.transferencista.id,
          'el evento trae al nuevo dueño'
        )
      }
      for (const quien of [m2, t3]) assert.equal(quien.recibidos.length, 0)
    })

    dbTest('si un transferencista pasa a no disponible, sus giros se reparten y todos se enteran', async () => {
      const w = await escenario()
      const [admin, t1, t2, t3] = await Promise.all([w.admin, w.t1.user, w.t2.user, w.t3.user].map(comoUsuario))

      const resultado = await transferencistaService.setAvailability(w.t1.transferencista.id, false)

      assert.ok(!('error' in resultado), `error inesperado: ${JSON.stringify(resultado)}`)
      await pausa()
      const nuevoDueno = eventos(admin.recibidos, 'giro:assigned')[0].datos.giro?.transferencista as { id: string }
      assert.ok([w.t2.transferencista.id, w.t3.transferencista.id].includes(nuevoDueno.id))
      assert.equal(eventos(t1.recibidos, 'giro:assigned').length, 1, 'el que salió lo ve irse')
      const elElegido = nuevoDueno.id === w.t2.transferencista.id ? t2 : t3
      const elOtro = elElegido === t2 ? t3 : t2
      assert.equal(eventos(elElegido.recibidos, 'giro:assigned').length, 1, 'el nuevo lo ve llegar')
      assert.equal(elOtro.recibidos.length, 0, 'el tercero no se entera')
    })
  })

  describe('qué datos ve cada uno', () => {
    dbTest('solo el admin ve la ganancia del sistema; el minorista ve la suya; el transferencista ninguna', async () => {
      const w = await escenario()
      const [admin, m1, t1] = await Promise.all([w.admin, w.m1.user, w.t1.user].map(comoUsuario))
      const { giroSocketManager } = await import('@/websocket')

      giroSocketManager.broadcastGiroCreated(w.giro)
      await pausa()

      const delAdmin = eventos(admin.recibidos, 'giro:created')[0].datos.giro as Record<string, unknown>
      const delMinorista = eventos(m1.recibidos, 'giro:created')[0].datos.giro as Record<string, unknown>
      const delTransferencista = eventos(t1.recibidos, 'giro:created')[0].datos.giro as Record<string, unknown>

      assert.ok('systemProfit' in delAdmin && 'minoristaProfit' in delAdmin)
      assert.ok(!('systemProfit' in delMinorista) && 'minoristaProfit' in delMinorista)
      assert.ok(!('systemProfit' in delTransferencista) && !('minoristaProfit' in delTransferencista))
      for (const giro of [delAdmin, delMinorista, delTransferencista]) {
        assert.equal(giro.id, w.giro.id)
        assert.equal(giro.status, w.giro.status)
      }
    })
  })
})
