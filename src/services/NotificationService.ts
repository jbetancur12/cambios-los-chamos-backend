// Importamos la entidad User para la relación.
import { User } from '../entities/User'
// Usamos el nombre y la ruta de la entidad de tokens que especificaste
import { UserFcmToken } from '@/entities/UserFcmToken'
// Importamos la inyección de dependencias global de tu proyecto
import { DI } from '@/di'
import { logger } from '@/lib/logger'
import { MAX_TOKENS_PER_USER, sendPushToUser } from '@/lib/notification_sender'

/**
 * Servicio encargado de gestionar el registro y actualización de tokens FCM
 * y el envío de notificaciones.
 */
export class NotificationService {
  // No se necesita el constructor si usas DI global

  /**
   * Guarda o actualiza un token de FCM en la base de datos, asociándolo a un usuario.
   * Este método gestiona el "upsert" del token.
   * @param userId - ID del usuario (Transferencista, Administrador, etc.) logueado.
   * @param fcmToken - Token de FCM proporcionado por el dispositivo.
   */
  public async saveOrUpdateFcmToken(userId: string, fcmToken: string): Promise<void> {
    // Obtenemos los repositorios a través de la inyección global (DI)
    // Nota: Asumimos que UserRepo es la entidad User (para findOneOrFail)
    const userRepo = DI.em.getRepository(User)
    const userFcmTokenRepo = DI.em.getRepository(UserFcmToken) // Repositorio de tokens FCM

    try {
      // 1. Buscar la entidad User
      const user = await userRepo.findOneOrFail({ id: userId })

      // 2. Guardar el token o reasignarlo a este usuario. Es un solo upsert para que dos registros simultáneos
      // del mismo token no choquen. updatedAt marca el último uso del dispositivo.
      const now = new Date()
      await DI.em.upsert(
        UserFcmToken,
        { fcmToken, user, createdAt: now, updatedAt: now },
        { onConflictFields: ['fcmToken'], onConflictMergeFields: ['user', 'updatedAt'] }
      )

      // 3. Conservar solo los dispositivos usados más recientemente
      const oldest = await userFcmTokenRepo.find(
        { user: userId },
        {
          orderBy: { updatedAt: 'DESC', id: 'DESC' },
          offset: MAX_TOKENS_PER_USER,
          limit: 1,
          fields: ['id', 'updatedAt'],
        }
      )
      if (oldest.length > 0) {
        const deleted = await userFcmTokenRepo.nativeDelete({
          user: userId,
          $or: [
            { updatedAt: { $lt: oldest[0].updatedAt } },
            { updatedAt: oldest[0].updatedAt, id: { $lte: oldest[0].id } },
          ],
        })
        logger.info(`[FCM] Eliminados ${deleted} tokens antiguos del usuario ${userId}.`)
      }
    } catch (error) {
      // Si el usuario no se encuentra (findOneOrFail falla)
      logger.error({ error }, `[FCM] Error al guardar token: Usuario ${userId} no encontrado o error de DB.`)
      throw new Error('Usuario no válido o error de base de datos.')
    }
  }

  /**
   * Envía una notificación push a todos los dispositivos registrados del usuario.
   */
  public async sendNotificationToUser(
    userId: string,
    title: string,
    body: string,
    data?: Record<string, string>
  ): Promise<void> {
    await sendPushToUser(userId, {
      notification: { title, body },
      data: data || {},
      ...(data?.giroId ? { webpush: { notification: { tag: data.giroId } } } : {}),
    })
  }
}

// Exportamos una instancia del servicio para que sea un singleton en el proyecto
export const notificationService = new NotificationService()
