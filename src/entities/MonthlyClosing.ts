import { Entity, PrimaryKey, Property, ManyToOne, Unique } from '@mikro-orm/core'
import { v4 as uuidv4 } from 'uuid'
import { User } from './User'

/** Mes cerrado. Sus movimientos quedan bloqueados en la base de datos (ver la migración que crea esta tabla). */
@Entity({ tableName: 'monthly_closings' })
export class MonthlyClosing {
  @PrimaryKey()
  id: string = uuidv4()

  @Property({ length: 7 })
  @Unique()
  period!: string // AAAA-MM

  @Property()
  startsAt!: Date // Incluido

  @Property()
  endsAt!: Date // No incluido

  @Property({ type: 'text', nullable: true })
  note?: string

  @ManyToOne(() => User, { deleteRule: 'restrict', updateRule: 'cascade' })
  closedBy!: User

  @Property()
  closedAt: Date = new Date()
}
