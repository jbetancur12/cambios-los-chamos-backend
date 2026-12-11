import { z } from 'zod'

export const closeMonthSchema = z.object({
  note: z.string().max(1000, 'La nota no puede pasar de 1000 caracteres').optional(),
})
