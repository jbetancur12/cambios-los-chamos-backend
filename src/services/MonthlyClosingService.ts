import { EntityManager } from '@mikro-orm/postgresql'
import { DI } from '@/di'
import { MinoristaTransactionType } from '@/entities/MinoristaTransaction'
import { MonthlyClosing } from '@/entities/MonthlyClosing'
import { MonthlyClosingBalance } from '@/entities/MonthlyClosingBalance'
import { User } from '@/entities/User'

/** Los cierres arrancan aquí, con el saldo que cada minorista traía. Los meses anteriores no se muestran. */
export const FIRST_PERIOD = '2026-12'

/** Los centavos del redondeo no cuentan como diferencia. */
const TOLERANCE = 1

const CLOSING_LOCK = 727100

/** OPEN: el mes en curso. PENDING: ya terminó y falta cerrarlo. */
export type PeriodStatus = 'OPEN' | 'PENDING' | 'CLOSED'

export interface Period {
  period: string
  status: PeriodStatus
}

export interface ClosingRow {
  minoristaId: string
  minoristaName: string
  openingBalance: number
  recharges: number
  discounts: number
  profit: number
  refunds: number
  adjustments: number
  expectedBalance: number
  closingBalance: number
  difference: number
  matches: boolean
}

export interface ClosingDetail extends Period {
  canClose: boolean
  note?: string
  closedBy?: string
  closedAt?: Date
  rows: ClosingRow[]
}

export type CloseError =
  | 'PERIOD_NOT_FOUND'
  | 'PERIOD_NOT_FINISHED'
  | 'ALREADY_CLOSED'
  | 'PREVIOUS_PERIOD_OPEN'
  | 'NOTE_REQUIRED'

const round = (value: number) => Math.round(value * 100) / 100
const isMatch = (difference: number) => Math.abs(difference) < TOLERANCE

const nextPeriod = (period: string) => {
  const [year, month] = period.split('-').map(Number)
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`
}

/** Medianoche de Colombia (UTC-5, sin horario de verano) del día 1. */
const startOf = (period: string) => new Date(`${period}-01T00:00:00-05:00`)

const periodOf = (date: Date) => new Date(date.getTime() - 5 * 60 * 60 * 1000).toISOString().slice(0, 7)

export class MonthlyClosingService {
  /** Meses desde el primero hasta el actual, el más reciente primero. */
  async listPeriods(now = new Date(), em: EntityManager = DI.em): Promise<Period[]> {
    const closed = new Set((await em.find(MonthlyClosing, {})).map((c) => c.period))
    const current = periodOf(now)
    const periods: Period[] = []
    for (let period = FIRST_PERIOD; period <= current; period = nextPeriod(period)) {
      periods.unshift({ period, status: closed.has(period) ? 'CLOSED' : period === current ? 'OPEN' : 'PENDING' })
    }
    return periods
  }

  async getPeriod(period: string, now = new Date()): Promise<ClosingDetail | { error: 'PERIOD_NOT_FOUND' }> {
    const periods = await this.listPeriods(now)
    const found = periods.find((p) => p.period === period)
    if (!found) return { error: 'PERIOD_NOT_FOUND' }

    if (found.status !== 'CLOSED') {
      const oldestPending = periods.filter((p) => p.status === 'PENDING').pop()
      return { ...found, canClose: oldestPending?.period === period, rows: await this.calculate(DI.em, period) }
    }

    const closing = await DI.em.findOneOrFail(MonthlyClosing, { period }, { populate: ['closedBy'] })
    const balances = await DI.em.find(MonthlyClosingBalance, { closing }, { orderBy: { minoristaName: 'ASC' } })
    return {
      ...found,
      canClose: false,
      note: closing.note ?? undefined,
      closedBy: closing.closedBy.fullName,
      closedAt: closing.closedAt,
      rows: balances.map((b) => ({
        minoristaId: b.minorista.id,
        minoristaName: b.minoristaName,
        openingBalance: b.openingBalance,
        recharges: b.recharges,
        discounts: b.discounts,
        profit: b.profit,
        refunds: b.refunds,
        adjustments: b.adjustments,
        expectedBalance: b.expectedBalance,
        closingBalance: b.closingBalance,
        difference: b.difference,
        matches: isMatch(b.difference),
      })),
    }
  }

  /** Cierra un mes terminado. Se cierran en orden y, si algo no cuadra, hay que dejar una nota. */
  async close(
    period: string,
    user: User,
    note?: string,
    now = new Date()
  ): Promise<{ period: string } | { error: CloseError }> {
    return DI.em.transactional(async (em) => {
      // Dos cierres a la vez: el segundo espera y encuentra el mes ya cerrado
      await em.execute('select pg_advisory_xact_lock(?)', [CLOSING_LOCK])
      // Espera a los movimientos que se estén guardando: todos bloquean primero la fila de su minorista
      await em.execute('select id from minoristas order by id for update')

      const periods = await this.listPeriods(now, em)
      const status = periods.find((p) => p.period === period)?.status
      if (!status) return { error: 'PERIOD_NOT_FOUND' as const }
      if (status === 'OPEN') return { error: 'PERIOD_NOT_FINISHED' as const }
      if (status === 'CLOSED') return { error: 'ALREADY_CLOSED' as const }
      if (periods.some((p) => p.period < period && p.status !== 'CLOSED')) {
        return { error: 'PREVIOUS_PERIOD_OPEN' as const }
      }

      const rows = await this.calculate(em, period)
      const cleanNote = note?.trim() || undefined
      if (!cleanNote && rows.some((row) => !row.matches)) return { error: 'NOTE_REQUIRED' as const }

      const closing = em.create(MonthlyClosing, {
        period,
        startsAt: startOf(period),
        endsAt: startOf(nextPeriod(period)),
        note: cleanNote,
        closedBy: em.getReference(User, user.id),
        closedAt: now,
      })
      em.persist(closing)
      for (const row of rows) {
        em.persist(
          em.create(MonthlyClosingBalance, {
            closing,
            minorista: row.minoristaId,
            minoristaName: row.minoristaName,
            openingBalance: row.openingBalance,
            recharges: row.recharges,
            discounts: row.discounts,
            profit: row.profit,
            refunds: row.refunds,
            adjustments: row.adjustments,
            expectedBalance: row.expectedBalance,
            closingBalance: row.closingBalance,
            difference: row.difference,
          })
        )
      }
      await em.flush()
      return { period }
    })
  }

  /**
   * La cuenta del mes: saldo inicial + abonos - giros + ganancia + devoluciones + ajustes, contra el saldo que quedó
   * en el último movimiento. El saldo inicial es el del cierre anterior; en el primer mes, el que traía.
   */
  private async calculate(em: EntityManager, period: string): Promise<ClosingRow[]> {
    const start = startOf(period)
    const end = startOf(nextPeriod(period))
    const lastBalanceBefore = `(
      select case when coalesce(t.current_balance_in_favor, 0) > 0
        then t.current_balance_in_favor else -coalesce(t.accumulated_debt, 0) end
      from minorista_transactions t
      where t.minorista_id = m.id and t.created_at < ?
      order by t.created_at desc, t.id desc limit 1
    )`

    const rows: Record<string, string>[] = await em.execute(
      `select m.id, u.full_name as name,
        coalesce((
          select b.closing_balance from monthly_closing_balances b
          join monthly_closings c on c.id = b.closing_id
          where b.minorista_id = m.id and c.ends_at = ?
        ), ${lastBalanceBefore}, 0) as opening,
        coalesce(${lastBalanceBefore}, 0) as closing,
        s.recharges, s.discounts, s.profit, s.refunds, s.adjustments
      from minoristas m
      join users u on u.id = m.user_id
      cross join lateral (
        select
          coalesce(sum(t.amount) filter (where t.type = ?), 0) as recharges,
          coalesce(sum(t.amount) filter (where t.type = ?), 0) as discounts,
          coalesce(sum(t.profit_earned) filter (where t.type = ?), 0) as profit,
          -- La devolución reintegra el giro menos la ganancia que ya se había sumado
          coalesce(sum(round(t.amount * 0.95, 2)) filter (where t.type = ?), 0) as refunds,
          -- Un cambio de cupo no cambia lo que debe el minorista
          coalesce(sum(t.amount) filter (
            where t.type = ? and coalesce(t.description, '') not like 'Cambio de cupo:%'
          ), 0) as adjustments
        from minorista_transactions t
        where t.minorista_id = m.id and t.created_at >= ? and t.created_at < ?
      ) s
      order by u.full_name, m.id`,
      [
        start,
        start,
        end,
        MinoristaTransactionType.RECHARGE,
        MinoristaTransactionType.DISCOUNT,
        MinoristaTransactionType.DISCOUNT,
        MinoristaTransactionType.REFUND,
        MinoristaTransactionType.ADJUSTMENT,
        start,
        end,
      ]
    )

    return rows.map((row) => {
      const openingBalance = Number(row.opening)
      const recharges = Number(row.recharges)
      const discounts = Number(row.discounts)
      const profit = Number(row.profit)
      const refunds = Number(row.refunds)
      const adjustments = Number(row.adjustments)
      const closingBalance = Number(row.closing)
      const expectedBalance = round(openingBalance + recharges - discounts + profit + refunds + adjustments)
      const difference = round(closingBalance - expectedBalance)
      return {
        minoristaId: row.id,
        minoristaName: row.name,
        openingBalance,
        recharges,
        discounts,
        profit,
        refunds,
        adjustments,
        expectedBalance,
        closingBalance,
        difference,
        matches: isMatch(difference),
      }
    })
  }
}

export const monthlyClosingService = new MonthlyClosingService()
