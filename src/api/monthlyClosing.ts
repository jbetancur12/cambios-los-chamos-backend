import express, { Request, Response } from 'express'
import { requireRole } from '@/middleware/authMiddleware'
import { ApiResponse } from '@/lib/apiResponse'
import { validateBody } from '@/lib/zodUtils'
import { UserRole } from '@/entities/User'
import { closeMonthSchema } from '@/schemas/monthlyClosingSchema'
import { monthlyClosingService } from '@/services/MonthlyClosingService'

export const monthlyClosingRouter = express.Router()

// ------------------ LISTAR MESES ------------------
monthlyClosingRouter.get('/', requireRole(UserRole.SUPER_ADMIN), async (_req: Request, res: Response) => {
  res.json(ApiResponse.success({ periods: await monthlyClosingService.listPeriods() }))
})

// ------------------ VER UN MES ------------------
monthlyClosingRouter.get('/:period', requireRole(UserRole.SUPER_ADMIN), async (req: Request, res: Response) => {
  const result = await monthlyClosingService.getPeriod(req.params.period)
  if ('error' in result) {
    return res.status(404).json(ApiResponse.notFound('Mes', req.params.period))
  }
  res.json(ApiResponse.success(result))
})

// ------------------ CERRAR UN MES ------------------
monthlyClosingRouter.post(
  '/:period/close',
  requireRole(UserRole.SUPER_ADMIN),
  validateBody(closeMonthSchema),
  async (req: Request, res: Response) => {
    const user = req.context?.requestUser?.user
    if (!user) {
      return res.status(401).json(ApiResponse.unauthorized())
    }

    const result = await monthlyClosingService.close(req.params.period, user, req.body.note)
    if ('error' in result) {
      switch (result.error) {
        case 'PERIOD_NOT_FOUND':
          return res.status(404).json(ApiResponse.notFound('Mes', req.params.period))
        case 'PERIOD_NOT_FINISHED':
          return res.status(400).json(ApiResponse.badRequest('El mes todavía no ha terminado'))
        case 'PREVIOUS_PERIOD_OPEN':
          return res.status(400).json(ApiResponse.badRequest('Primero hay que cerrar el mes anterior'))
        case 'NOTE_REQUIRED':
          return res
            .status(400)
            .json(ApiResponse.badRequest('Hay saldos que no cuadran: escribe una nota para poder cerrar'))
        case 'ALREADY_CLOSED':
          return res.status(409).json(ApiResponse.conflict('Este mes ya está cerrado'))
      }
    }
    res.status(201).json(ApiResponse.success(result))
  }
)
