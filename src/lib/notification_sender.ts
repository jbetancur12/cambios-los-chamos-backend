import admin from './admin_init'
import { logger } from './logger'
import { DI } from '@/di'
import { UserFcmToken } from '@/entities/UserFcmToken'
import { FRONTEND_URL } from '@/settings'

const formatCurrency = (value: number) => {
  return new Intl.NumberFormat('es-VE', {
    style: 'currency',
    currency: 'VES',
    minimumFractionDigits: 0,
  }).format(value)
}

// Códigos con los que Firebase indica que un token ya no sirve y puede borrarse
const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
])

// Dispositivos por usuario que se conservan y reciben avisos (los usados más recientemente).
// Firebase rechaza el envío completo si se le pasan más de 500 tokens.
export const MAX_TOKENS_PER_USER = 20

/**
 * Envía un aviso a los dispositivos más recientes del usuario y borra los tokens que Firebase declara inválidos.
 * Nunca lanza: un fallo del aviso no debe afectar a la operación que lo originó. Usa su propio EntityManager
 * porque puede seguir corriendo cuando la petición ya respondió.
 */
export async function sendPushToUser(
  userId: string,
  message: Omit<admin.messaging.MulticastMessage, 'tokens'>
): Promise<void> {
  try {
    const em = DI.orm.em.fork()
    const records = await em.find(
      UserFcmToken,
      { user: userId },
      { orderBy: { updatedAt: 'DESC', id: 'DESC' }, limit: MAX_TOKENS_PER_USER }
    )
    if (records.length === 0) return

    const tokens = records.map((r) => r.fcmToken)
    const response = await admin.messaging().sendEachForMulticast({ ...message, tokens })
    logger.info(`[FCM] Usuario ${userId}: ${response.successCount} enviadas, ${response.failureCount} fallidas`)

    // Solo se borran los tokens que Firebase declara inválidos; un fallo pasajero (servidor no disponible,
    // cuota, error interno) no debe borrar un token que sigue funcionando.
    const invalidTokens: string[] = []
    response.responses.forEach((r, i) => {
      if (r.success) return
      const code = r.error?.code ?? 'desconocido'
      if (INVALID_TOKEN_CODES.has(code)) invalidTokens.push(tokens[i])
      else logger.warn({ code, userId }, '[FCM] Falló el envío a un token; se conserva (no es un token inválido)')
    })

    if (invalidTokens.length > 0) {
      await em.nativeDelete(UserFcmToken, { fcmToken: { $in: invalidTokens } })
      logger.info(`[FCM] Eliminados ${invalidTokens.length} tokens inválidos.`)
    }
  } catch (error) {
    logger.error({ error, userId }, '[FCM] Error enviando la notificación')
  }
}

export async function sendGiroAssignedNotification(
  userId: string,
  giroId: string,
  amountBs: number,
  executionType: string = 'Giro'
): Promise<void> {
  const title = executionType === 'PAGO_MOVIL' ? '💸 Nuevo Pago Móvil' : `💸 Nuevo ${executionType} Asignado`

  // Clean up execution type for display if needed
  let displayType = 'giro'
  if (executionType === 'PAGO_MOVIL') displayType = 'pago móvil'
  else if (executionType === 'RECARGA') displayType = 'recarga'
  else if (executionType === 'TRANSFERENCIA') displayType = 'giro'

  await sendPushToUser(userId, {
    notification: {
      title: title,
      body: `Se te ha asignado un nuevo ${displayType} por ${formatCurrency(amountBs)}. ¡Procésalo ahora!`,
    },
    data: {
      giro_id: giroId,
      amount_bs: amountBs.toString(),
      tipo: 'giro_asignado',
      execution_type: executionType,
    },
    webpush: {
      headers: {
        Urgency: 'high',
      },
      notification: {
        icon: `${FRONTEND_URL}/icons/icon-192x192.png`,
        badge: `${FRONTEND_URL}/icons/icon-192x192.png`,
        // Mismo tag que usa el service worker: así el aviso se ve una sola vez
        tag: giroId,
      },
    },
  })
}
