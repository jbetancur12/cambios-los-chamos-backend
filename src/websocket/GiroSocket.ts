import { Server as SocketIOServer, Socket } from 'socket.io'
import { Giro } from '@/entities/Giro'
import { User, UserRole } from '@/entities/User'
import { MinoristaTransaction } from '@/entities/MinoristaTransaction'
import { DI } from '@/di'
import { verifyAccessToken } from '@/lib/tokenUtils'
import { isTokenRevoked } from '@/lib/revokedTokens'
import { logger } from '@/lib/logger'

interface ConnectedUser {
  socketId: string
  userId: string
  role: UserRole
  minoristaId?: string
  transferencistaId?: string
}

const readCookie = (header: string | undefined, name: string): string | undefined => {
  if (!header) return undefined
  const part = header.split(';').find((c) => c.trim().startsWith(name + '='))
  return part ? decodeURIComponent(part.trim().slice(name.length + 1)) : undefined
}

export class GiroSocketManager {
  private io: SocketIOServer
  private connectedUsers: Map<string, ConnectedUser> = new Map()

  constructor(io: SocketIOServer) {
    this.io = io
    this.setupAuthentication()
    this.setupConnectionHandlers()
  }

  /**
   * La identidad sale del JWT del handshake (auth.token o cookie accessToken), nunca de lo que diga el cliente.
   * Sin un token válido la conexión se rechaza.
   */
  private setupAuthentication() {
    this.io.use(async (socket, next) => {
      try {
        const authToken = socket.handshake.auth?.token
        const token: string | undefined =
          typeof authToken === 'string' && authToken ? authToken : readCookie(socket.handshake.headers.cookie, 'accessToken')
        const decoded = token ? verifyAccessToken(token) : null
        if (!token || !decoded) return next(new Error('UNAUTHORIZED'))
        if (await isTokenRevoked(token)) return next(new Error('UNAUTHORIZED'))

        const user = await DI.orm.em
          .fork()
          .findOne(User, { email: decoded.email }, { populate: ['minorista', 'transferencista'] })
        if (!user || user.deletedAt) return next(new Error('UNAUTHORIZED'))

        const identity: Omit<ConnectedUser, 'socketId'> = {
          userId: user.id,
          role: user.role,
          minoristaId: user.minorista?.id,
          transferencistaId: user.transferencista?.id,
        }
        socket.data.user = identity
        next()
      } catch (err) {
        logger.error({ err }, '[SOCKET] Error autenticando conexión')
        next(new Error('UNAUTHORIZED'))
      }
    })
  }

  private setupConnectionHandlers() {
    this.io.on('connection', (socket: Socket) => {
      const identity = socket.data.user as Omit<ConnectedUser, 'socketId'>
      this.connectedUsers.set(socket.id, { socketId: socket.id, ...identity })

      // Salas según la identidad verificada (se sincronizan vía Redis)
      socket.join('user:' + identity.userId)
      if (identity.role === UserRole.SUPER_ADMIN || identity.role === UserRole.ADMIN) {
        socket.join('admins')
      }
      if (identity.minoristaId) socket.join('minorista:' + identity.minoristaId)
      if (identity.transferencistaId) socket.join('transferencista:' + identity.transferencistaId)

      // Compatibilidad: los clientes viejos todavía mandan este evento; se ignora porque la identidad ya es la del token
      socket.on('user:connected', () => undefined)

      socket.on('disconnect', () => {
        this.connectedUsers.delete(socket.id)
      })
    })
  }

  /**
   * Emite un evento de giro solo a quien le corresponde: admins (todo), el minorista dueño (sin la ganancia del
   * sistema) y los transferencistas del giro, el actual y el anterior si lo hubo (sin ganancias).
   */
  private emitToGiroAudience(
    event: string,
    giro: Giro,
    extra: Record<string, unknown> = {},
    previousTransferencistaId?: string
  ) {
    const transferencistaIds = [giro.transferencista?.id, previousTransferencistaId].filter(
      (id, i, all): id is string => !!id && all.indexOf(id) === i
    )
    const full = this.serializeGiro(giro)
    const timestamp = new Date().toISOString()
    const { systemProfit: _systemProfit, ...forMinorista } = full
    const { minoristaProfit: _minoristaProfit, ...forTransferencista } = forMinorista

    this.io.to('admins').emit(event, { giro: full, ...extra, timestamp })
    if (giro.minorista?.id) {
      this.io.to('minorista:' + giro.minorista.id).emit(event, { giro: forMinorista, ...extra, timestamp })
    }
    for (const id of transferencistaIds) {
      this.io.to('transferencista:' + id).emit(event, { giro: forTransferencista, ...extra, timestamp })
    }
  }

  /**
   * Emitir evento cuando se crea un nuevo giro
   * Filtrado por rol: MINORISTA solo ve sus propios giros, TRANSFERENCISTA solo los asignados
   */
  broadcastGiroCreated(giro: Giro) {
    this.emitToGiroAudience('giro:created', giro)
  }

  /**
   * Emitir evento cuando se actualiza un giro
   * Filtrado por rol: MINORISTA solo su giro, TRANSFERENCISTA solo asignado
   */
  broadcastGiroUpdated(giro: Giro, changeType: 'rate' | 'status' | 'beneficiary' | 'other' = 'other') {
    this.emitToGiroAudience('giro:updated', giro, { changeType })
  }

  /**
   * Emitir evento cuando se devuelve un giro
   */
  broadcastGiroReturned(giro: Giro, reason: string) {
    this.emitToGiroAudience('giro:returned', giro, { reason })
  }

  /**
   * Emitir evento cuando se ejecuta un giro
   */
  broadcastGiroExecuted(giro: Giro) {
    this.emitToGiroAudience('giro:executed', giro)
  }

  /**
   * Emitir evento cuando se marca giro como procesando
   */
  broadcastGiroProcessing(giro: Giro) {
    this.emitToGiroAudience('giro:processing', giro)
  }

  /**
   * Emitir evento cuando se reasigna un giro
   */
  broadcastGiroAssigned(giro: Giro, previousTransferencistaId?: string) {
    // El transferencista anterior también recibe el evento, para ver el giro salir de su lista
    this.emitToGiroAudience('giro:assigned', giro, {}, previousTransferencistaId)
  }

  /**
   * Serializar giro para envío por WebSocket
   * Incluye relaciones populadas
   */
  private serializeGiro(giro: Giro) {
    return {
      id: giro.id,
      beneficiaryName: giro.beneficiaryName,
      beneficiaryId: giro.beneficiaryId,
      bankName: giro.bankName,
      accountNumber: giro.accountNumber,
      phone: giro.phone,
      amountInput: giro.amountInput,
      currencyInput: giro.currencyInput,
      amountBs: giro.amountBs,
      bcvValueApplied: giro.bcvValueApplied,
      commission: giro.commission,
      systemProfit: giro.systemProfit,
      minoristaProfit: giro.minoristaProfit,
      status: giro.status,
      executionType: giro.executionType,
      returnReason: giro.returnReason,
      paymentProofKey: giro.paymentProofKey,
      createdAt: giro.createdAt,
      updatedAt: giro.updatedAt,
      completedAt: giro.completedAt,
      minorista: giro.minorista ? { id: giro.minorista.id } : undefined,
      transferencista: giro.transferencista
        ? {
          id: giro.transferencista.id,
          user: giro.transferencista.user
            ? {
              id: giro.transferencista.user.id,
              fullName: giro.transferencista.user.fullName,
            }
            : undefined,
        }
        : undefined,
      rateApplied: giro.rateApplied
        ? {
          id: giro.rateApplied.id,
          buyRate: giro.rateApplied.buyRate,
          sellRate: giro.rateApplied.sellRate,
          usd: giro.rateApplied.usd,
          bcv: giro.rateApplied.bcv,
          isCustom: giro.rateApplied.isCustom,
        }
        : undefined,
    }
  }

  /**
   * Emitir evento cuando se elimina un giro
   * Nota: Esta función solo recibe giroId, así que envía a admins
   * Para incluir minorista/transferencista, actualizar con giro completo
   */
  broadcastGiroDeleted(giroId: string, audience: { minoristaId?: string; transferencistaId?: string } = {}) {
    const payload = { giroId, timestamp: new Date().toISOString() }
    this.io.to('admins').emit('giro:deleted', payload)
    if (audience.minoristaId) this.io.to('minorista:' + audience.minoristaId).emit('giro:deleted', payload)
    if (audience.transferencistaId) {
      this.io.to('transferencista:' + audience.transferencistaId).emit('giro:deleted', payload)
    }
  }

  /**
   * Enviar mensaje a todos los admins usando rooms (compatible con Redis adapter)
   */
  private broadcastToAdmins(event: string, payload: unknown) {
    // Usar rooms de Socket.IO que se sincronizan automáticamente vía Redis
    this.io.to('admins').emit(event, payload)
  }

  /**
   * Enviar mensaje a un minorista específico usando rooms (compatible con Redis adapter)
   */
  private broadcastToMinorista(minoristaId: string, event: string, payload: unknown) {
    this.io.to(`minorista:${minoristaId}`).emit(event, payload)
  }

  /**
   * Enviar mensaje a un transferencista específico usando rooms (compatible con Redis adapter)
   */
  private broadcastToTransferencista(transferencistaId: string, event: string, payload: unknown) {
    this.io.to(`transferencista:${transferencistaId}`).emit(event, payload)
  }

  /**
   * Obtener número de usuarios conectados
   */
  getConnectedCount(): number {
    return this.connectedUsers.size
  }

  /**
   * Obtener información de usuarios conectados
   */
  getConnectedUsers(): ConnectedUser[] {
    return Array.from(this.connectedUsers.values())
  }
  /**
   * Emitir evento cuando se actualiza el balance de un minorista
   */
  broadcastMinoristaBalanceUpdate(minoristaId: string, availableCredit: number, creditBalance: number) {
    const payload = {
      minoristaId,
      availableCredit,
      creditBalance,
      timestamp: new Date().toISOString(),
    }

    // Enviar al minorista y a los admins
    this.broadcastToMinorista(minoristaId, 'minorista:balance_updated', payload)
    this.broadcastToAdmins('minorista:balance_updated', payload)
  }

  /**
   * Emitir evento cuando se crea o actualiza una transacción de minorista
   */
  broadcastMinoristaTransactionUpdate(transaction: MinoristaTransaction) {
    const payload = {
      transaction: this.serializeMinoristaTransaction(transaction),
      timestamp: new Date().toISOString(),
    }

    // Enviar al minorista y a los admins
    this.broadcastToMinorista(transaction.minorista.id, 'minorista:transaction_updated', payload)
    this.broadcastToAdmins('minorista:transaction_updated', payload)
  }

  private serializeMinoristaTransaction(t: MinoristaTransaction) {
    return {
      id: t.id,
      amount: t.amount,
      type: t.type,
      status: t.status,
      previousBalance: t.previousAvailableCredit,
      currentBalance: t.availableCredit,
      previousBalanceInFavor: t.previousBalanceInFavor ?? 0,
      currentBalanceInFavor: t.currentBalanceInFavor ?? 0,
      balanceInFavorUsed: t.balanceInFavorUsed,
      creditUsed: t.creditUsed,
      externalDebt: t.externalDebt,
      profitEarned: t.profitEarned,
      createdBy: t.createdBy
        ? {
          id: t.createdBy.id,
          fullName: t.createdBy.fullName,
          email: t.createdBy.email,
        }
        : undefined,
      minorista: t.minorista ? { id: t.minorista.id } : undefined,
      createdAt: t.createdAt,
    }
  }
}

export let giroSocketManager: GiroSocketManager
export function setGiroSocketManager(manager: GiroSocketManager) {
  giroSocketManager = manager
}
