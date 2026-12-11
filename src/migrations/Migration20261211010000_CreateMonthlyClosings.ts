import { Migration } from '@mikro-orm/migrations'

/** Cierres mensuales de minoristas y el bloqueo de los movimientos de los meses cerrados. */
export class Migration20261211010000_CreateMonthlyClosings extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "monthly_closings" (
        "id" varchar(255) not null,
        "period" varchar(7) not null,
        "starts_at" timestamptz not null,
        "ends_at" timestamptz not null,
        "note" text null,
        "closed_by_id" varchar(255) not null,
        "closed_at" timestamptz not null,
        constraint "monthly_closings_pkey" primary key ("id"),
        constraint "monthly_closings_period_unique" unique ("period"),
        constraint "monthly_closings_closed_by_id_foreign" foreign key ("closed_by_id")
          references "users" ("id") on update cascade on delete restrict
      );
    `)
    this.addSql(`
      create table "monthly_closing_balances" (
        "id" varchar(255) not null,
        "closing_id" varchar(255) not null,
        "minorista_id" varchar(255) not null,
        "minorista_name" varchar(255) not null,
        "opening_balance" numeric(18,2) not null,
        "recharges" numeric(18,2) not null,
        "discounts" numeric(18,2) not null,
        "profit" numeric(18,2) not null,
        "refunds" numeric(18,2) not null,
        "adjustments" numeric(18,2) not null,
        "expected_balance" numeric(18,2) not null,
        "closing_balance" numeric(18,2) not null,
        "difference" numeric(18,2) not null,
        constraint "monthly_closing_balances_pkey" primary key ("id"),
        constraint "monthly_closing_balances_closing_id_minorista_id_unique" unique ("closing_id", "minorista_id"),
        constraint "monthly_closing_balances_closing_id_foreign" foreign key ("closing_id")
          references "monthly_closings" ("id") on update cascade on delete restrict,
        constraint "monthly_closing_balances_minorista_id_foreign" foreign key ("minorista_id")
          references "minoristas" ("id") on update cascade on delete restrict
      );
    `)
    this.addLock()
  }

  /** El bloqueo vive en la base de datos para que tampoco lo salten los scripts ni los cambios manuales. */
  addLock(): void {
    this.addSql(`
      create or replace function reject_closed_month_change() returns trigger language plpgsql as $$
      begin
        -- Completar o cancelar un giro de un mes cerrado solo cambia su estado: eso no altera el saldo
        if tg_op = 'UPDATE' then
          if (old.minorista_id, old.type, old.amount, old.profit_earned, old.available_credit,
              old.current_balance_in_favor, old.accumulated_debt, old.created_at)
            is not distinct from
            (new.minorista_id, new.type, new.amount, new.profit_earned, new.available_credit,
             new.current_balance_in_favor, new.accumulated_debt, new.created_at)
          then
            return new;
          end if;
        end if;
        if exists (
          select 1 from monthly_closings c
          where (tg_op <> 'INSERT' and old.created_at >= c.starts_at and old.created_at < c.ends_at)
             or (tg_op <> 'DELETE' and new.created_at >= c.starts_at and new.created_at < c.ends_at)
        ) then
          raise exception 'El mes de este movimiento ya está cerrado: la corrección va en un movimiento del mes actual';
        end if;
        if tg_op = 'DELETE' then
          return old;
        end if;
        return new;
      end;
      $$;
    `)
    this.addSql(`
      create or replace trigger minorista_transactions_closed_month
      before insert or update or delete on "minorista_transactions"
      for each row execute function reject_closed_month_change();
    `)
    this.addSql(`
      create or replace function reject_closing_change() returns trigger language plpgsql as $$
      begin
        raise exception 'Un cierre mensual no se puede modificar ni borrar';
      end;
      $$;
    `)
    for (const table of ['monthly_closings', 'monthly_closing_balances']) {
      this.addSql(`
        create or replace trigger ${table}_immutable
        before update or delete on "${table}"
        for each row execute function reject_closing_change();
      `)
    }
  }

  override async down(): Promise<void> {
    this.addSql('drop trigger if exists minorista_transactions_closed_month on "minorista_transactions";')
    this.addSql('drop table if exists "monthly_closing_balances";')
    this.addSql('drop table if exists "monthly_closings";')
    this.addSql('drop function if exists reject_closed_month_change();')
    this.addSql('drop function if exists reject_closing_change();')
  }
}
