import { describe, before, beforeEach, after, mock } from 'node:test'
import assert from 'node:assert/strict'
import { DI } from '@/di'
import { Minorista } from '@/entities/Minorista'
import {
  MinoristaTransaction,
  MinoristaTransactionStatus,
  MinoristaTransactionType,
} from '@/entities/MinoristaTransaction'
import { User, UserRole } from '@/entities/User'
import { Migration20261211010000_CreateMonthlyClosings } from '@/migrations/Migration20261211010000_CreateMonthlyClosings'
import { minoristaService } from '@/services/MinoristaService'
import { minoristaTransactionService } from '@/services/MinoristaTransactionService'
import { monthlyClosingService } from '@/services/MonthlyClosingService'
import { setupTestDb, resetTestDb, closeTestDb, dbTest, inContext } from './helpers/db'
import { createMinorista, createUser } from './helpers/factories'
import { startTestApp } from './helpers/http'

const { RECHARGE, DISCOUNT, REFUND } = MinoristaTransactionType
const ENERO = new Date('2027-01-01T06:00:00-05:00')
const FEBRERO = new Date('2027-02-01T06:00:00-05:00')

const sql = (query: string, params: unknown[] = []) => DI.orm.em.getConnection().execute(query, params)

describe('Cierres mensuales de minoristas', () => {
  before(async () => {
    await setupTestDb()
    // El esquema de pruebas sale de las entidades: el bloqueo se agrega con el mismo SQL de la migración
    const migration = new Migration20261211010000_CreateMonthlyClosings(DI.orm.em.getDriver() as never, {} as never)
    migration.addLock()
    for (const query of migration.getQueries()) await sql(String(query))
  })
  beforeEach(resetTestDb)
  after(closeTestDb)

  /** Ejecuta algo como si fuera esa fecha (hora de Colombia). */
  const enFecha = async <T>(fecha: string, fn: () => Promise<T>): Promise<T> => {
    mock.timers.enable({ apis: ['Date'], now: new Date(`${fecha}-05:00`) })
    try {
      return await inContext(fn)
    } finally {
      mock.timers.reset()
    }
  }

  const mover = (
    minorista: Minorista,
    admin: User,
    type: MinoristaTransactionType,
    amount: number,
    fecha: string,
    status = MinoristaTransactionStatus.COMPLETED
  ) =>
    enFecha(fecha, async () => {
      const result = await minoristaTransactionService.createTransaction({
        minoristaId: minorista.id,
        type,
        amount,
        status,
        createdBy: admin,
      })
      assert.ok(!('error' in result))
      return result.id
    })

  const mundo = async () => {
    const admin = await createUser(UserRole.SUPER_ADMIN)
    const { minorista, user } = await createMinorista()
    return { admin, minorista, user }
  }

  const ver = async (period: string, now: Date) => {
    const detail = await inContext(() => monthlyClosingService.getPeriod(period, now))
    assert.ok(!('error' in detail))
    return detail
  }
  const cerrar = (period: string, admin: User, now: Date, note?: string) =>
    inContext(() => monthlyClosingService.close(period, admin, note, now))

  dbTest('la cuenta del mes arranca con el saldo que traía y cuadra con abonos, giros y devoluciones', async () => {
    const { admin, minorista } = await mundo()
    await mover(minorista, admin, RECHARGE, 80_000, '2026-11-30T23:59:59')
    await mover(minorista, admin, DISCOUNT, 100_000, '2026-12-01T00:00:00')
    await mover(minorista, admin, REFUND, 100_000, '2026-12-05T10:00:00')
    await mover(minorista, admin, DISCOUNT, 200_000, '2026-12-31T23:59:59')
    await mover(minorista, admin, RECHARGE, 50_000, '2027-01-01T00:00:00')

    const { rows, status, canClose } = await ver('2026-12', ENERO)
    assert.equal(status, 'PENDING')
    assert.equal(canClose, true)
    assert.deepEqual(rows, [
      {
        minoristaId: minorista.id,
        minoristaName: minorista.user.fullName,
        openingBalance: 80_000,
        recharges: 0,
        discounts: 300_000,
        profit: 15_000,
        refunds: 95_000,
        adjustments: 0,
        expectedBalance: -110_000,
        closingBalance: -110_000,
        difference: 0,
        matches: true,
      },
    ])
  })

  dbTest('cambiar el cupo no altera el saldo del mes', async () => {
    const { admin, minorista } = await mundo()
    await mover(minorista, admin, DISCOUNT, 100_000, '2026-12-02T10:00:00')
    await enFecha('2026-12-03T10:00:00', () => minoristaService.setCreditLimit(minorista.id, 2_000_000, admin))

    const [row] = (await ver('2026-12', ENERO)).rows
    assert.equal(row.closingBalance, -95_000)
    assert.equal(row.adjustments, 0)
    assert.equal(row.matches, true)
  })

  dbTest('no existen los meses anteriores a diciembre de 2026', async () => {
    const { admin, minorista } = await mundo()
    await mover(minorista, admin, RECHARGE, 1_000, '2026-10-10T10:00:00')
    assert.deepEqual(await monthlyClosingService.listPeriods(ENERO), [
      { period: '2027-01', status: 'OPEN' },
      { period: '2026-12', status: 'PENDING' },
    ])
    for (const period of ['2026-11', '2026-13', '2027-02', 'x']) {
      assert.deepEqual(await monthlyClosingService.getPeriod(period, ENERO), { error: 'PERIOD_NOT_FOUND' })
      assert.deepEqual(await cerrar(period, admin, ENERO), { error: 'PERIOD_NOT_FOUND' })
    }
  })

  dbTest('se cierra en orden, solo meses terminados y una sola vez', async () => {
    const { admin } = await mundo()
    assert.deepEqual(await cerrar('2026-12', admin, new Date('2026-12-31T23:59:00-05:00')), {
      error: 'PERIOD_NOT_FINISHED',
    })
    assert.deepEqual(await cerrar('2027-01', admin, FEBRERO), { error: 'PREVIOUS_PERIOD_OPEN' })

    const simultaneos = await Promise.all([cerrar('2026-12', admin, ENERO), cerrar('2026-12', admin, ENERO)])
    assert.equal(simultaneos.filter((r) => 'period' in r).length, 1)
    assert.equal(simultaneos.filter((r) => 'error' in r && r.error === 'ALREADY_CLOSED').length, 1)
    assert.deepEqual(await cerrar('2027-01', admin, FEBRERO), { period: '2027-01' })
  })

  dbTest('el saldo final de un mes es el inicial del siguiente', async () => {
    const { admin, minorista } = await mundo()
    await mover(minorista, admin, DISCOUNT, 100_000, '2026-12-10T10:00:00')
    await mover(minorista, admin, RECHARGE, 95_000, '2027-01-10T10:00:00')
    await cerrar('2026-12', admin, ENERO)

    const [row] = (await ver('2027-01', FEBRERO)).rows
    assert.equal(row.openingBalance, -95_000)
    assert.equal(row.closingBalance, 0)
    assert.equal(row.matches, true)
  })

  dbTest('un descuadre se detecta y exige una nota para cerrar', async () => {
    const { admin, minorista } = await mundo()
    const id = await mover(minorista, admin, DISCOUNT, 100_000, '2026-12-10T10:00:00')
    await sql('update minorista_transactions set accumulated_debt = accumulated_debt - 15000 where id = ?', [id])

    const [row] = (await ver('2026-12', ENERO)).rows
    assert.equal(row.difference, 15_000)
    assert.equal(row.matches, false)
    assert.deepEqual(await cerrar('2026-12', admin, ENERO, '  '), { error: 'NOTE_REQUIRED' })
    assert.deepEqual(await cerrar('2026-12', admin, ENERO, 'Se cobra en enero'), { period: '2026-12' })

    const cerrado = await ver('2026-12', FEBRERO)
    assert.equal(cerrado.status, 'CLOSED')
    assert.equal(cerrado.note, 'Se cobra en enero')
    assert.equal(cerrado.closedBy, admin.fullName)
    assert.equal(cerrado.rows[0].difference, 15_000)
  })

  dbTest('un mes cerrado queda bloqueado, pero sus giros pendientes se pueden completar', async () => {
    const { admin, minorista } = await mundo()
    const { PENDING, COMPLETED } = MinoristaTransactionStatus
    const id = await mover(minorista, admin, DISCOUNT, 100_000, '2026-12-31T22:00:00', PENDING)
    await cerrar('2026-12', admin, ENERO)

    const cerrado = /ya está cerrado/
    const inmutable = /no se puede modificar/
    await assert.rejects(sql('update minorista_transactions set amount = 1 where id = ?', [id]), cerrado)
    await assert.rejects(sql('delete from minorista_transactions where id = ?', [id]), cerrado)
    await assert.rejects(
      sql(`update minorista_transactions set created_at = '2027-01-05 10:00-05' where id = ?`, [id]),
      cerrado
    )
    await assert.rejects(mover(minorista, admin, RECHARGE, 1_000, '2026-12-15T10:00:00'), cerrado)
    await assert.rejects(sql(`update monthly_closings set note = 'otra'`), inmutable)
    await assert.rejects(sql('delete from monthly_closing_balances'), inmutable)

    await inContext(() => minoristaTransactionService.updateTransactionStatus(id, COMPLETED))
    const movimiento = await DI.orm.em.fork().findOneOrFail(MinoristaTransaction, { id })
    assert.equal(movimiento.status, COMPLETED)

    // Devolver en enero un giro de diciembre entra en enero
    await mover(minorista, admin, REFUND, 100_000, '2027-01-03T10:00:00')
    const [enero] = (await ver('2027-01', FEBRERO)).rows
    assert.equal(enero.refunds, 95_000)
    assert.equal(enero.matches, true)
  })

  dbTest('por HTTP solo entra el superadmin', async () => {
    const { admin, user } = await mundo()
    const administrador = await createUser(UserRole.ADMIN)
    const app = await startTestApp()
    try {
      for (const as of [user, administrador, undefined]) {
        const esperado = as ? 403 : 401
        assert.equal((await app.request('GET', '/monthly-closing', { as })).status, esperado)
        assert.equal((await app.request('GET', '/monthly-closing/2026-12', { as })).status, esperado)
        assert.equal((await app.request('POST', '/monthly-closing/2026-12/close', { as, body: {} })).status, esperado)
      }
      assert.equal((await app.request('GET', '/monthly-closing', { as: admin })).status, 200)
      assert.equal((await app.request('GET', '/monthly-closing/2020-01', { as: admin })).status, 404)
    } finally {
      await app.close()
    }
  })
})
