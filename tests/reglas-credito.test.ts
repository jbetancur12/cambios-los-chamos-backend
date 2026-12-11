import { describe, before, beforeEach, after, mock } from 'node:test'
import assert from 'node:assert/strict'
import { DI } from '@/di'
import { Giro, GiroStatus } from '@/entities/Giro'
import { Minorista } from '@/entities/Minorista'
import { MinoristaTransaction } from '@/entities/MinoristaTransaction'
import { UserRole } from '@/entities/User'
import { giroService } from '@/services/GiroService'
import { reportService } from '@/services/ReportService'
import { whatsAppNotificationService } from '@/services/WhatsAppNotificationService'
import { setupTestDb, resetTestDb, closeTestDb, dbTest, readFresh, inContext } from './helpers/db'
import { startTestApp, type TestApp } from './helpers/http'
import {
  createAdmin,
  createAssignmentTracker,
  createBank,
  createMinorista,
  createOperatorAmount,
  createRate,
  createRechargeAmount,
  createRechargeOperator,
  createTransferencista,
  giroInput,
  type MinoristaOptions,
} from './helpers/factories'

// Reglas de negocio del crédito del minorista (cupo 100,000 salvo que se diga otra cosa):
// - un giro descuenta del crédito y le devuelve el 5% de ganancia al disponible
// - un giro no puede superar disponible + saldo a favor
// - un abono que pasa de la deuda deja el resto como saldo a favor
// - el saldo a favor se gasta primero
// - cancelar o devolver un giro deja todo como estaba, ganancia incluida
// - nunca puede haber saldo a favor y deuda a la vez

describe('Reglas de crédito del minorista', () => {
  let app: TestApp

  before(async () => {
    mock.method(whatsAppNotificationService, 'notifyGiroCompleted', async () => undefined)
    await setupTestDb()
    app = await startTestApp()
  })
  beforeEach(resetTestDb)
  after(async () => {
    mock.restoreAll()
    await app.close()
    await closeTestDb()
  })

  const escenario = async (minorista: MinoristaOptions = {}) => {
    const admin = await createAdmin()
    const bank = await createBank()
    const rate = await createRate(admin)
    await createAssignmentTracker()
    const transferencista = await createTransferencista()
    const m = await createMinorista({ creditLimit: 100_000, ...minorista })
    return { admin, bank, rate, transferencista, m }
  }
  type Escenario = Awaited<ReturnType<typeof escenario>>

  const estado = async (id: string) => {
    const m = await readFresh(Minorista, id)
    const disponible = Number(m.availableCredit)
    const aFavor = Number(m.creditBalance)
    const cupo = Number(m.creditLimit)
    return { disponible, aFavor, cupo, deuda: Math.max(0, cupo - disponible - aFavor) }
  }
  const saldos = async (id: string) => {
    const { disponible, aFavor } = await estado(id)
    return { disponible, aFavor }
  }
  const cerca = (a: number, b: number) => Math.abs(a - b) < 0.01

  // Cada operación corre en su propio contexto, como una petición HTTP: así no lee saldos viejos de la memoria
  const giro = (w: Escenario, monto: number) =>
    inContext(() =>
      giroService.createGiro(
        giroInput(w.bank, w.rate, { minoristaId: w.m.minorista.id, amountInput: monto, amountBs: monto / 100 }),
        w.m.user
      )
    )
  const cancelar = (w: Escenario, g: Giro) => inContext(() => giroService.deleteGiro(g.id, w.m.user))
  const giroOk = async (w: Escenario, monto: number) => {
    const r = await giro(w, monto)
    assert.ok(!('error' in r), `giro de ${monto}: error inesperado ${JSON.stringify(r)}`)
    return r as Giro
  }
  const abonar = (w: Escenario, monto: number) =>
    app.request('POST', `/minorista/${w.m.minorista.id}/pay-debt`, { as: w.admin, body: { amount: monto } })
  const movimientos = (id: string) => DI.orm.em.fork().find(MinoristaTransaction, { minorista: id })

  describe('un giro descuenta del crédito y suma la ganancia del 5%', () => {
    dbTest('giro menor al cupo: 100,000 - 40,000 + 2,000 = 62,000 disponible y 38,000 de deuda', async () => {
      const w = await escenario()
      await giroOk(w, 40_000)
      const e = await estado(w.m.minorista.id)
      assert.deepEqual([e.disponible, e.aFavor, e.deuda], [62_000, 0, 38_000])
    })

    dbTest('giro con todo lo que le queda: 100,000 - 100,000 + 5,000 = 5,000 y 95,000 de deuda', async () => {
      const w = await escenario()
      await giroOk(w, 100_000)
      const e = await estado(w.m.minorista.id)
      assert.deepEqual([e.disponible, e.aFavor, e.deuda], [5_000, 0, 95_000])
    })

    dbTest('la ganancia conserva los decimales', async () => {
      const w = await escenario()
      await giroOk(w, 22_554) // 5% = 1,127.70
      assert.ok(cerca((await estado(w.m.minorista.id)).disponible, 78_573.7))
    })
  })

  describe('un giro que supera los fondos no sale', () => {
    dbTest('un peso por encima de los fondos se rechaza y no toca nada', async () => {
      const w = await escenario()

      const r = await giro(w, 100_001)

      assert.deepEqual(r, { error: 'INSUFFICIENT_BALANCE' })
      assert.equal(await DI.orm.em.fork().count(Giro), 0)
      assert.equal((await movimientos(w.m.minorista.id)).length, 0)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 100_000, aFavor: 0 })
    })

    dbTest('el caso reportado: 102,000 con cupo de 100,000 se rechaza', async () => {
      const w = await escenario()
      assert.deepEqual(await giro(w, 102_000), { error: 'INSUFFICIENT_BALANCE' })
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 100_000, aFavor: 0 })
    })

    dbTest('un giro igual a los fondos sí sale', async () => {
      const w = await escenario()
      await giroOk(w, 100_000)
    })

    dbTest('la ganancia del propio giro no cuenta como fondos', async () => {
      // 100,000 de fondos: un giro de 105,000 "se pagaría solo" con el 5% (5,250), pero no debe salir
      const w = await escenario()
      assert.deepEqual(await giro(w, 105_000), { error: 'INSUFFICIENT_BALANCE' })
    })

    dbTest('con deuda, solo puede gastar lo que tiene disponible', async () => {
      const w = await escenario({ availableCredit: 40_000 }) // deuda 60,000
      assert.deepEqual(await giro(w, 40_001), { error: 'INSUFFICIENT_BALANCE' })
      await giroOk(w, 40_000)
      assert.equal((await estado(w.m.minorista.id)).disponible, 2_000)
    })

    dbTest('los fondos son disponible + saldo a favor: puede superar el cupo con saldo a favor', async () => {
      const w = await escenario({ creditBalance: 50_000 }) // fondos 150,000 con cupo 100,000
      assert.deepEqual(await giro(w, 150_001), { error: 'INSUFFICIENT_BALANCE' })
      await giroOk(w, 150_000)
    })

    dbTest('dos giros simultáneos que juntos superan los fondos: sale uno solo', async () => {
      const w = await escenario()
      const pedir = () => inContext(() => giro(w, 60_000))

      const resultados = await Promise.all([pedir(), pedir()])

      assert.equal(resultados.filter((r) => !('error' in r)).length, 1)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 43_000, aFavor: 0 })
    })
  })

  describe('el saldo a favor se gasta primero', () => {
    dbTest('saldo a favor de 50,000 y giro de 30,000: queda 21,500 a favor (20,000 + 1,500 de ganancia)', async () => {
      const w = await escenario({ creditBalance: 50_000 })
      await giroOk(w, 30_000)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 100_000, aFavor: 21_500 })
    })

    dbTest('giro de 120,000 con cupo de 100,000 y 50,000 a favor: queda 36,000 de cupo y debe 64,000', async () => {
      const w = await escenario({ creditBalance: 50_000 })
      await giroOk(w, 120_000)
      // 50,000 del saldo a favor + 70,000 del crédito (quedan 30,000) + 6,000 de ganancia
      const e = await estado(w.m.minorista.id)
      assert.deepEqual([e.disponible, e.aFavor, e.deuda], [36_000, 0, 64_000])
    })

    dbTest('un giro igual al saldo a favor lo agota y la ganancia queda a favor', async () => {
      const w = await escenario({ creditBalance: 50_000 })
      await giroOk(w, 50_000)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 100_000, aFavor: 2_500 })
    })
  })

  describe('abonos a la deuda', () => {
    dbTest('un abono parcial baja la deuda lo abonado', async () => {
      const w = await escenario({ availableCredit: 60_000 })
      assert.equal((await abonar(w, 30_000)).status, 200)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 90_000, aFavor: 0 })
    })

    dbTest('un abono exacto deja la deuda en cero y sin saldo a favor', async () => {
      const w = await escenario({ availableCredit: 60_000 })
      await abonar(w, 40_000)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 100_000, aFavor: 0 })
    })

    dbTest('un abono mayor a la deuda deja el resto como saldo a favor, en un solo movimiento', async () => {
      const w = await escenario({ availableCredit: 60_000 })
      await abonar(w, 50_000)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 100_000, aFavor: 10_000 })
      assert.equal((await movimientos(w.m.minorista.id)).length, 1)
    })

    dbTest('un abono hecho cuando no hay deuda va completo a saldo a favor', async () => {
      const w = await escenario()
      await abonar(w, 25_000)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 100_000, aFavor: 25_000 })
    })
  })

  describe('el caso de la hoja de cálculo', () => {
    dbTest('giro de 50,000, abono de 100,000 y giro de 120,000', async () => {
      const w = await escenario()
      const id = w.m.minorista.id

      await giroOk(w, 50_000)
      let e = await estado(id)
      assert.deepEqual([e.disponible, e.deuda], [52_500, 47_500])

      await abonar(w, 100_000)
      e = await estado(id)
      assert.deepEqual([e.disponible, e.aFavor, e.deuda], [100_000, 52_500, 0])

      // fondos 152,500: gasta 52,500 a favor y 67,500 del crédito, más 6,000 de ganancia
      await giroOk(w, 120_000)
      e = await estado(id)
      assert.deepEqual([e.disponible, e.aFavor, e.deuda], [38_500, 0, 61_500])
    })
  })

  describe('cancelar o devolver un giro', () => {
    dbTest('cancelar devuelve el cupo y anula la ganancia', async () => {
      const w = await escenario()
      const g = await giroOk(w, 40_000)

      const r = await cancelar(w, g)

      assert.ok(!('error' in r), JSON.stringify(r))
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 100_000, aFavor: 0 })
    })

    dbTest('cancelar un giro pagado con saldo a favor lo devuelve al saldo a favor', async () => {
      const w = await escenario({ creditBalance: 50_000 })
      const g = await giroOk(w, 120_000)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 36_000, aFavor: 0 })

      await cancelar(w, g)

      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 100_000, aFavor: 50_000 })
    })

    dbTest('una devolución del administrador deja el saldo como antes del giro', async () => {
      const w = await escenario()
      const g = await giroOk(w, 70_000)

      await giroService.returnGiro(g.id, 'Cuenta inválida', w.admin)

      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 100_000, aFavor: 0 })
    })

    // Rango amplio: los reportes ajustan las fechas por zona horaria
    const rango = () => ({ desde: new Date(Date.now() - 2 * 86_400_000), hasta: new Date(Date.now() + 2 * 86_400_000) })

    dbTest('el giro cancelado ya no suma ganancia en los totales del minorista ni del sistema', async () => {
      const w = await escenario()
      const g = await giroOk(w, 40_000) // ganancia total 4,000: 2,000 del minorista y 2,000 del sistema
      const totales = () => giroService.getGiroTotals({ userId: w.m.user.id, userRole: UserRole.MINORISTA })
      const antes = await totales()
      assert.equal(antes.minoristaProfit, 2_000, 'antes de cancelar la ganancia cuenta')
      assert.equal(antes.systemProfit, 2_000)

      await cancelar(w, g)

      assert.equal((await readFresh(Giro, g.id)).status, GiroStatus.CANCELADO)
      const despues = await totales()
      assert.equal(despues.minoristaProfit, 0, 'cancelado: la ganancia se anula también para el sistema')
      assert.equal(despues.systemProfit, 0)
    })

    dbTest('los reportes no suman la ganancia de un giro cancelado', async () => {
      const w = await escenario()
      const { desde, hasta } = rango()
      const g = await giroOk(w, 40_000)
      await giroOk(w, 10_000) // este sigue activo: ganancia total 1,000 (500 y 500)

      await cancelar(w, g)

      const sistema = await reportService.getSystemProfitReport(desde, hasta)
      assert.equal(sistema.totalProfit, 500, 'ganancia del sistema solo del giro activo')
      assert.equal(sistema.totalMinoristaProfit, 500)
      const minorista = await reportService.getMinoristaGiroReport(w.m.minorista.id, desde, hasta)
      assert.equal(minorista.totalProfit, 500)
      const tendencia = await reportService.getSystemProfitTrendReport(desde, hasta)
      assert.equal(tendencia.totalProfit, 500)
      const ranking = await reportService.getMinoristaProfitReport(desde, hasta)
      assert.equal(ranking.minoristas[0].totalProfit, 500)
    })

    dbTest('un giro devuelto tampoco suma ganancia en totales ni reportes', async () => {
      const w = await escenario()
      const { desde, hasta } = rango()
      const g = await giroOk(w, 40_000)

      await inContext(() => giroService.returnGiro(g.id, 'Cuenta inválida', w.admin))

      const totales = await giroService.getGiroTotals({ userId: w.m.user.id, userRole: UserRole.MINORISTA })
      assert.equal(totales.minoristaProfit, 0)
      assert.equal(totales.systemProfit, 0)
      assert.equal((await reportService.getSystemProfitReport(desde, hasta)).totalProfit, 0)
    })
  })

  describe('la misma regla en pago móvil y recarga', () => {
    const pagoMovil = (w: Escenario, monto: number, user = w.m.user) =>
      app.request('POST', '/giro/mobile-payment/create', {
        as: user,
        body: { cedula: '555', bankId: w.bank.id, phone: '04141234567', amountCop: monto },
      })

    dbTest('un pago móvil que supera los fondos se rechaza y no toca nada', async () => {
      const w = await escenario({ availableCredit: 50_000 })
      const res = await pagoMovil(w, 80_000)
      assert.equal(res.status, 400)
      assert.equal(await DI.orm.em.fork().count(Giro), 0)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 50_000, aFavor: 0 })
    })

    dbTest('un pago móvil que supera el cupo pero cabe con saldo a favor sale', async () => {
      const w = await escenario({ availableCredit: 50_000, creditBalance: 40_000 })
      const res = await pagoMovil(w, 80_000)
      assert.equal(res.status, 201)
    })

    dbTest('un pago móvil mayor que los fondos por menos que su propia ganancia se rechaza', async () => {
      const w = await escenario({ availableCredit: 78_000 })
      assert.equal((await pagoMovil(w, 80_000)).status, 400, '80,000 > 78,000 aunque la ganancia sea 4,000')
    })

    dbTest('una recarga que supera los fondos se rechaza', async () => {
      const w = await escenario({ availableCredit: 3_000 })
      const operador = await createRechargeOperator({ name: 'Movistar' })
      const monto = await createRechargeAmount(w.admin, 50) // 50 Bs x 100 = 5,000 COP
      await createOperatorAmount(operador, monto)

      const res = await app.request('POST', '/giro/recharge/create', {
        as: w.m.user,
        body: { operatorId: operador.id, amountBsId: monto.id, phone: '04141234567', contactoEnvia: 'Carlos' },
      })

      assert.equal(res.status, 400)
      assert.equal(await DI.orm.em.fork().count(Giro), 0)
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 3_000, aFavor: 0 })
    })
  })

  describe('nunca saldo a favor con deuda a la vez', () => {
    dbTest('un estado heredado con deuda y saldo a favor se cuadra en el siguiente movimiento', async () => {
      const w = await escenario({ availableCredit: 60_000, creditBalance: 20_000 })

      await abonar(w, 1_000)

      // el saldo a favor cubre la deuda: 60,000 + 1,000 + 20,000
      assert.deepEqual(await saldos(w.m.minorista.id), { disponible: 81_000, aFavor: 0 })
    })

    dbTest('un giro y un pago de deuda al mismo tiempo no dejan saldo a favor con deuda (caso del 22-oct)', async () => {
      for (let intento = 0; intento < 6; intento++) {
        const w = await escenario({ creditLimit: 1_000_000, availableCredit: 700_000 }) // deuda 300,000
        const id = w.m.minorista.id

        const [g, pago] = await Promise.all([
          inContext(() => giro(w, 200_000)),
          inContext(() => abonar(w, 400_000)),
        ])

        assert.ok(!('error' in g), JSON.stringify(g))
        assert.equal(pago.status, 200)
        const e = await estado(id)
        // fondos: 700,000 - 190,000 (giro neto) + 400,000 = 910,000, y es deuda pura de 90,000
        assert.ok(cerca(e.disponible + e.aFavor, 910_000), `intento ${intento}: fondos ${e.disponible + e.aFavor}`)
        assert.ok(!(e.aFavor > 0 && e.disponible < e.cupo), `intento ${intento}: saldo a favor con deuda ${JSON.stringify(e)}`)
        assert.equal(e.aFavor, 0)
      }
    })

    dbTest('varias operaciones al azar mantienen los saldos coherentes en cada paso', async () => {
      // Generador con semilla fija: la misma secuencia en cada corrida
      let semilla = 20_261_026
      const azar = () => {
        semilla = (semilla + 0x6d2b79f5) | 0
        let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
      const monto = () => (Math.floor(azar() * 150) + 1) * 1_000

      const w = await escenario()
      const id = w.m.minorista.id
      const abiertos: Array<{ giro: Giro; monto: number }> = []
      let fondos = 100_000 // modelo: disponible + saldo a favor

      for (let paso = 1; paso <= 80; paso++) {
        const dado = azar()
        let que: string
        if (dado < 0.5) {
          const m = monto()
          que = `giro de ${m}`
          const r = await giro(w, m)
          if (m <= fondos) {
            assert.ok(!('error' in r), `paso ${paso} (${que}): debía salir con fondos ${fondos}`)
            abiertos.push({ giro: r as Giro, monto: m })
            fondos -= m * 0.95
          } else {
            assert.deepEqual(r, { error: 'INSUFFICIENT_BALANCE' }, `paso ${paso} (${que}): fondos ${fondos}`)
          }
        } else if (dado < 0.8 || abiertos.length === 0) {
          const m = monto()
          que = `abono de ${m}`
          assert.equal((await abonar(w, m)).status, 200)
          fondos += m
        } else {
          const { giro: g, monto: m } = abiertos.splice(Math.floor(azar() * abiertos.length), 1)[0]
          que = `cancelación del giro de ${m}`
          await cancelar(w, g)
          fondos += m * 0.95
        }

        const e = await estado(id)
        const donde = `paso ${paso} (${que}): ${JSON.stringify(e)}, modelo ${fondos}`
        assert.ok(cerca(e.disponible + e.aFavor, fondos), `los fondos no cuadran con el modelo. ${donde}`)
        assert.ok(e.disponible >= 0 && e.aFavor >= 0, `saldo negativo. ${donde}`)
        assert.ok(e.disponible <= e.cupo, `el disponible supera el cupo. ${donde}`)
        assert.ok(!(e.aFavor > 0 && e.disponible < e.cupo), `saldo a favor con deuda. ${donde}`)
      }
    })
  })
})
