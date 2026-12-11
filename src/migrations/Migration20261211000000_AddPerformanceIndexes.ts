import { Migration } from '@mikro-orm/migrations'

/** Índices para las búsquedas que hoy recorren la tabla completa (por minorista, transferencista, giro y usuario). */
export class Migration20261211000000_AddPerformanceIndexes extends Migration {
  private readonly indexes: [name: string, table: string, columns: string][] = [
    ['giros_minorista_id_created_at_index', 'giros', '"minorista_id", "created_at"'],
    ['giros_transferencista_id_created_at_index', 'giros', '"transferencista_id", "created_at"'],
    ['giros_completed_at_index', 'giros', '"completed_at"'],
    ['minorista_transactions_minorista_id_created_at_index', 'minorista_transactions', '"minorista_id", "created_at"'],
    ['minorista_transactions_giro_id_index', 'minorista_transactions', '"giro_id"'],
    ['user_fcm_tokens_user_id_updated_at_index', 'user_fcm_tokens', '"user_id", "updated_at"'],
  ]

  override async up(): Promise<void> {
    for (const [name, table, columns] of this.indexes) {
      this.addSql(`create index if not exists "${name}" on "${table}" (${columns});`)
    }
  }

  override async down(): Promise<void> {
    for (const [name] of this.indexes) {
      this.addSql(`drop index if exists "${name}";`)
    }
  }
}
