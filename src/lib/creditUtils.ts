interface CreditSnapshot {
  creditLimit: number
  availableCredit: number
  creditBalance?: number | null
}

/** Fondos totales con los que puede operar: crédito disponible + saldo a favor. */
export function getTotalAvailable(m: Pick<CreditSnapshot, 'availableCredit' | 'creditBalance'>): number {
  return m.availableCredit + (m.creditBalance || 0)
}

/** Deuda real: cupo usado que el saldo a favor aún no cubre. */
export function getDebt(m: CreditSnapshot): number {
  return Math.max(0, m.creditLimit - getTotalAvailable(m))
}

/**
 * Invariante: no puede haber saldo a favor mientras exista deuda.
 * Si hay ambos, el saldo a favor cubre la deuda (hasta donde alcance).
 */
export function normalizeBalances(
  creditLimit: number,
  availableCredit: number,
  balanceInFavor: number
): { availableCredit: number; balanceInFavor: number } {
  const gap = creditLimit - availableCredit
  if (balanceInFavor > 0 && gap > 0) {
    const covered = Math.min(balanceInFavor, gap)
    return { availableCredit: availableCredit + covered, balanceInFavor: balanceInFavor - covered }
  }
  return { availableCredit, balanceInFavor }
}
