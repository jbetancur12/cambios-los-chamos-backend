import { Entity, PrimaryKey, Property, ManyToOne, Unique } from '@mikro-orm/core'
import { v4 as uuidv4 } from 'uuid'
import { Minorista } from './Minorista'
import { MonthlyClosing } from './MonthlyClosing'

/** Saldo de un minorista en un mes cerrado. Positivo: saldo a favor. Negativo: deuda. */
@Entity({ tableName: 'monthly_closing_balances' })
@Unique({ properties: ['closing', 'minorista'] })
export class MonthlyClosingBalance {
  @PrimaryKey()
  id: string = uuidv4()

  @ManyToOne(() => MonthlyClosing, { deleteRule: 'restrict', updateRule: 'cascade' })
  closing!: MonthlyClosing

  @ManyToOne(() => Minorista, { deleteRule: 'restrict', updateRule: 'cascade' })
  minorista!: Minorista

  @Property()
  minoristaName!: string // Nombre al momento del cierre

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  openingBalance!: number

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  recharges!: number

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  discounts!: number

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  profit!: number

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  refunds!: number

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  adjustments!: number

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  expectedBalance!: number // Lo que da la cuenta

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  closingBalance!: number // Lo que quedó en la app

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  difference!: number
}
