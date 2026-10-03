type EnvLike = Record<string, string | undefined>
type LoggerLike = { error: (message: string) => void }

// Variables que, si faltan, caen a un valor por defecto inseguro en el código.
// Los valores nunca se imprimen: solo el nombre de la variable.
export function findInsecureDefaults(env: EnvLike): string[] {
  const missing: string[] = []
  // DB_PASSWORD solo se usa si no hay DATABASE_URL
  if (!env.DATABASE_URL && !env.DB_PASSWORD) missing.push('DB_PASSWORD')
  if (!env.SUPERADMIN_PASSWORD) missing.push('SUPERADMIN_PASSWORD')
  if (!env.RABBITMQ_PASSWORD) missing.push('RABBITMQ_PASSWORD')
  if (!env.WHATSAPP_WEBHOOK_VERIFY_TOKEN) missing.push('WHATSAPP_WEBHOOK_VERIFY_TOKEN')
  if (!env.MINIO_SECRET_KEY) missing.push('MINIO_SECRET_KEY')
  return missing
}

// En producción avisa (sin impedir el arranque) de cada variable que usa un valor por defecto inseguro.
export function warnInsecureDefaults(env: EnvLike, logger: LoggerLike): string[] {
  if (env.NODE_ENV !== 'production') return []
  const missing = findInsecureDefaults(env)
  for (const name of missing) {
    logger.error(
      `${name} no está definida en producción: se está usando un valor por defecto inseguro. Defínela en el .env.`
    )
  }
  return missing
}
