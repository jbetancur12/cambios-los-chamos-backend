import { Entity, PrimaryKey, Property, Enum, ManyToOne, Index, Opt } from '@mikro-orm/core'
import { v4 as uuidv4 } from 'uuid'
import { User } from './User'
import { Minorista } from './Minorista'
import { Transferencista } from './Transferencista'
import { ExchangeRate } from './ExchangeRate'
import { Currency } from './Bank'
import { BankAccount } from './BankAccount'

export enum GiroStatus {
  PENDIENTE = 'PENDIENTE',
  ASIGNADO = 'ASIGNADO',
  PROCESANDO = 'PROCESANDO',
  COMPLETADO = 'COMPLETADO',
  CANCELADO = 'CANCELADO',
  DEVUELTO = 'DEVUELTO',
}

export enum ExecutionType {
  TRANSFERENCIA = 'TRANSFERENCIA',
  PAGO_MOVIL = 'PAGO_MOVIL',
  EFECTIVO = 'EFECTIVO',
  ZELLE = 'ZELLE',
  OTROS = 'OTROS',
  RECARGA = 'RECARGA',
}

@Index({ properties: ['minorista', 'createdAt'] })
@Index({ properties: ['transferencista', 'createdAt'] })
@Index({ properties: ['completedAt'] })
@Entity({ tableName: 'giros' })
export class Giro {
  @PrimaryKey()
  id: string = uuidv4()

  @ManyToOne(() => Minorista, { nullable: true, deleteRule: 'restrict', updateRule: 'cascade' })
  minorista?: Minorista

  @ManyToOne(() => Transferencista, { nullable: true, deleteRule: 'restrict', updateRule: 'cascade' })
  transferencista?: Transferencista

  @ManyToOne(() => ExchangeRate, { deleteRule: 'restrict', updateRule: 'cascade' })
  rateApplied!: ExchangeRate

  @Property()
  beneficiaryName!: string

  @Property()
  beneficiaryId!: string

  @Property()
  bankName!: string

  @Property({ default: 0 })
  bankCode!: number

  @Property()
  accountNumber!: string

  @Property({ nullable: true })
  phone?: string

  @Property({ nullable: true })
  senderPhone?: string // Teléfono del remitente (quien envía dinero). Usado para notificaciones WhatsApp.

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  amountInput!: number

  @Enum(() => Currency)
  currencyInput!: Currency // COP o USD

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  amountBs!: number

  @Property({ type: 'decimal', precision: 18, scale: 2 })
  bcvValueApplied!: number

  @Property({ type: 'decimal', precision: 18, scale: 2, nullable: true })
  commission?: number

  // Ganancias del giro: ((monto/sellRate)*buyRate) - monto
  @Property({ type: 'decimal', precision: 18, scale: 2, default: 0 })
  systemProfit: number = 0 // 100% si admin/superadmin, 50% si minorista

  @Property({ type: 'decimal', precision: 18, scale: 2, default: 0 })
  minoristaProfit: number = 0 // 50% si minorista, 0 si admin/superadmin

  @Enum(() => GiroStatus)
  @Index()
  status: GiroStatus = GiroStatus.PENDIENTE

  @Property({ nullable: true })
  returnReason?: string

  @Property({ nullable: true })
  paymentProofKey?: string

  @ManyToOne(() => BankAccount, { nullable: true, deleteRule: 'restrict', updateRule: 'cascade' })
  bankAccountUsed?: BankAccount

  @Enum(() => ExecutionType)
  executionType?: ExecutionType

  @ManyToOne(() => User, { deleteRule: 'restrict', updateRule: 'cascade' })
  createdBy!: User

  @ManyToOne(() => User, { nullable: true, deleteRule: 'restrict', updateRule: 'cascade' })
  executedBy?: User

  @Property({ onCreate: () => new Date() })
  @Index()
  createdAt: Date = new Date()

  @Property({ onUpdate: () => new Date() })
  updatedAt: Date = new Date()

  @Property({ nullable: true })
  completedAt?: Date

  // Campos para Facturación Electrónica POS / Factus
  @Property({ default: false })
  @Index()
  isFacturado: boolean & Opt = false

  @Property({ nullable: true })
  facturaId?: string // El 'number' de la factura devuelto por Factus (e.g. SETT123)

  @Property({ default: 0 })
  facturaStatus: number & Opt = 0 // El estado retornado por Factus (1 = Validada)

  @Property({ nullable: true })
  facturaFecha?: Date

  @Property({ nullable: true })
  facturaType?: string // 'STANDARD' | 'MANDATO'

  @Property({ nullable: true })
  facturaCustomerIdentification?: string

  @Property({ nullable: true })
  facturaMandanteIdentification?: string
}
