import { DI } from '@/di'
import { User, UserRole } from '@/entities/User'
import { Minorista } from '@/entities/Minorista'
import { makePassword } from '@/lib/passwordUtils'
import { LockMode } from '@mikro-orm/core'
import { getDebt } from '@/lib/creditUtils'
import { minoristaTransactionService } from './MinoristaTransactionService'
import { MinoristaTransactionType } from '@/entities/MinoristaTransaction'

export interface CreateMinoristaInput {
  fullName: string
  email: string
  password: string
  balance?: number
}

export class MinoristaService {
  /**
   * Crea un usuario minorista con su perfil asociado
   */
  async createMinorista(data: CreateMinoristaInput): Promise<
    | {
        user: {
          id: string
          fullName: string
          email: string
          role: UserRole
          isActive: boolean
          emailVerified: boolean
        }
        minorista: {
          id: string
        }
      }
    | { error: 'EMAIL_ALREADY_EXISTS' }
  > {
    const userRepo = DI.em.getRepository(User)
    const minoristaRepo = DI.em.getRepository(Minorista)

    // Verificar si ya existe un usuario con el mismo email
    const existingUser = await userRepo.findOne({ email: data.email })
    if (existingUser) {
      return { error: 'EMAIL_ALREADY_EXISTS' }
    }

    // Hash de contraseña
    const hashedPassword = makePassword(data.password)

    // Crear usuario
    const user = userRepo.create({
      fullName: data.fullName,
      email: data.email,
      password: hashedPassword,
      role: UserRole.MINORISTA,
      isActive: true,
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    // Crear Minorista asociado
    const minorista = minoristaRepo.create({
      user,
      creditLimit: 0,
      availableCredit: 0,
      creditBalance: 0,
      profitPercentage: 0.05,
      transactions: [],
      giros: [],
    })

    // Guardar ambos en la misma transacción
    await DI.em.transactional(async (em) => {
      await em.persistAndFlush(user)
      await em.persistAndFlush(minorista)
    })

    // Retornar datos (sin contraseña)
    return {
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        isActive: user.isActive,
        emailVerified: user.emailVerified,
      },
      minorista: {
        id: minorista.id,
      },
    }
  }

  /**
   * Lista todos los minoristas con paginación
   */
  async listMinoristas(options?: { page?: number; limit?: number }): Promise<{
    total: number
    page: number
    limit: number
    minoristas: Array<{
      id: string

      creditLimit: number
      availableCredit: number
      creditBalance: number
      user: {
        id: string
        fullName: string
        email: string
        role: UserRole
        isActive: boolean
      }
    }>
  }> {
    const page = options?.page ?? 1
    const limit = options?.limit ?? 50
    const offset = (page - 1) * limit

    const minoristaRepo = DI.em.getRepository(Minorista)

    const [minoristas, total] = await minoristaRepo.findAndCount(
      { user: { deletedAt: null } },
      {
        limit,
        offset,
        populate: ['user'],
      }
    )

    // Retornar solo campos públicos
    const data = minoristas.map((m) => ({
      id: m.id,
      creditLimit: m.creditLimit,
      availableCredit: m.availableCredit,
      creditBalance: m.creditBalance,
      user: {
        id: m.user.id,
        fullName: m.user.fullName,
        email: m.user.email,
        role: m.user.role,
        isActive: m.user.isActive,
      },
    }))

    return {
      total,
      page,
      limit,
      minoristas: data,
    }
  }

  /**
   * Obtiene un minorista por ID de usuario
   */
  async getMinoristaByUserId(userId: string): Promise<
    | {
        id: string

        creditLimit: number
        availableCredit: number
        creditBalance: number
        user: {
          id: string
          fullName: string
          email: string
          role: UserRole
          isActive: boolean
        }
      }
    | { error: 'MINORISTA_NOT_FOUND' }
  > {
    const minoristaRepo = DI.em.getRepository(Minorista)

    const minorista = await minoristaRepo.findOne({ user: userId }, { populate: ['user'] })

    if (!minorista) {
      return { error: 'MINORISTA_NOT_FOUND' }
    }

    return {
      id: minorista.id,
      creditLimit: minorista.creditLimit,
      availableCredit: minorista.availableCredit,
      creditBalance: minorista.creditBalance,
      user: {
        id: minorista.user.id,
        fullName: minorista.user.fullName,
        email: minorista.user.email,
        role: minorista.user.role,
        isActive: minorista.user.isActive,
      },
    }
  }

  /**
   * Obtiene un minorista por ID
   */
  async getMinoristaById(minoristaId: string): Promise<
    | {
        id: string
        creditLimit: number
        availableCredit: number
        creditBalance: number
        user: {
          id: string
          fullName: string
          email: string
          role: UserRole
          isActive: boolean
        }
      }
    | { error: 'MINORISTA_NOT_FOUND' }
  > {
    const minoristaRepo = DI.em.getRepository(Minorista)

    const minorista = await minoristaRepo.findOne({ id: minoristaId }, { populate: ['user'] })

    if (!minorista) {
      return { error: 'MINORISTA_NOT_FOUND' }
    }

    return {
      id: minorista.id,
      creditLimit: minorista.creditLimit,
      availableCredit: minorista.availableCredit,
      creditBalance: minorista.creditBalance,
      user: {
        id: minorista.user.id,
        fullName: minorista.user.fullName,
        email: minorista.user.email,
        role: minorista.user.role,
        isActive: minorista.user.isActive,
      },
    }
  }

  /**
   * @deprecated Use minoristaTransactionService.createTransaction instead
   * Este método NO crea registro de auditoría. Usar MinoristaTransactionService para
   * asegurar que todas las modificaciones de balance queden en el historial.
   */
  async updateBalance(
    minoristaId: string,
    newBalance: number
  ): Promise<
    | {
        id: string
      }
    | { error: 'MINORISTA_NOT_FOUND' | 'INVALID_BALANCE' }
  > {
    if (newBalance < 0) {
      return { error: 'INVALID_BALANCE' }
    }

    const minoristaRepo = DI.em.getRepository(Minorista)

    const minorista = await minoristaRepo.findOne({ id: minoristaId })
    if (!minorista) {
      return { error: 'MINORISTA_NOT_FOUND' }
    }

    await DI.em.persistAndFlush(minorista)

    return {
      id: minorista.id,
    }
  }

  /**
   * Asigna un cupo de crédito a un minorista.
   * Lo ya usado (la deuda) se conserva: el crédito disponible sube o baja lo mismo que el cupo, y el cambio queda
   * como un movimiento de ajuste en el libro. No se puede bajar el cupo por debajo de lo que ya usó.
   */
  async setCreditLimit(
    minoristaId: string,
    creditLimit: number,
    createdBy: User
  ): Promise<
    | {
        id: string
        creditLimit: number
        availableCredit: number
        creditBalance: number
        user: {
          id: string
          fullName: string
          email: string
        }
      }
    | { error: 'MINORISTA_NOT_FOUND' | 'CREDIT_LIMIT_BELOW_USED' }
  > {
    try {
      return await DI.em.transactional(async (em) => {
        // Bloqueo para que un giro o un pago simultáneo no lea el cupo a medio cambiar
        const minorista = await em
          .getRepository(Minorista)
          .findOne({ id: minoristaId }, { lockMode: LockMode.PESSIMISTIC_WRITE })
        if (!minorista) {
          return { error: 'MINORISTA_NOT_FOUND' as const }
        }
        await em.populate(minorista, ['user'])

        const previousLimit = minorista.creditLimit
        const delta = creditLimit - previousLimit

        if (delta !== 0) {
          minorista.creditLimit = creditLimit
          await em.flush()

          // El disponible cambia lo mismo que el cupo, y el movimiento deja el registro de quién y cuándo
          const adjustment = await minoristaTransactionService.createTransaction(
            {
              minoristaId,
              amount: delta,
              type: MinoristaTransactionType.ADJUSTMENT,
              createdBy,
              description: `Cambio de cupo: ${previousLimit} → ${creditLimit}`,
            },
            em
          )
          if ('error' in adjustment) {
            // Lo que ya usó es mayor al cupo nuevo: se deshace el cambio de cupo
            throw new Error('CREDIT_LIMIT_BELOW_USED')
          }
        }

        return {
          id: minorista.id,
          creditLimit: minorista.creditLimit,
          availableCredit: minorista.availableCredit,
          creditBalance: minorista.creditBalance,
          user: {
            id: minorista.user.id,
            fullName: minorista.user.fullName,
            email: minorista.user.email,
          },
        }
      })
    } catch (error) {
      if (error instanceof Error && error.message === 'CREDIT_LIMIT_BELOW_USED') {
        return { error: 'CREDIT_LIMIT_BELOW_USED' }
      }
      throw error
    }
  }

  /**
   * Procesa un pago de deuda que restaura el crédito disponible
   * Si paga más de la deuda, el exceso se convierte en saldo a favor
   */
  async payDebt(
    minoristaId: string,
    amount: number,
    createdBy: User
  ): Promise<
    | {
        id: string
        creditLimit: number
        availableCredit: number
        creditBalance: number
        debtAmount: number
        user: {
          id: string
          fullName: string
          email: string
        }
      }
    | { error: 'MINORISTA_NOT_FOUND' | 'INSUFFICIENT_PAYMENT' }
  > {
    const minoristaRepo = DI.em.getRepository(Minorista)

    const exists = await minoristaRepo.findOne({ id: minoristaId })
    if (!exists) {
      return { error: 'MINORISTA_NOT_FOUND' }
    }

    // Una sola transacción bloqueada: la deuda se calcula dentro del lock, el abono cubre primero la deuda
    // y el excedente (si lo hay) pasa a saldo a favor. Evita leer la deuda fuera del lock y partir el pago.
    const transactionResult = await minoristaTransactionService.createTransaction({
      minoristaId,
      amount,
      type: MinoristaTransactionType.RECHARGE,
      createdBy,
    })

    if ('error' in transactionResult) {
      return { error: 'MINORISTA_NOT_FOUND' }
    }

    // Leer los valores actualizados (createTransaction corre en su propio EntityManager)
    const minorista = await minoristaRepo.findOneOrFail({ id: minoristaId }, { populate: ['user'], refresh: true })

    return {
      id: minorista.id,
      creditLimit: minorista.creditLimit,
      availableCredit: minorista.availableCredit,
      creditBalance: minorista.creditBalance,
      debtAmount: getDebt(minorista),
      user: {
        id: minorista.user.id,
        fullName: minorista.user.fullName,
        email: minorista.user.email,
      },
    }
  }
}

export const minoristaService = new MinoristaService()
