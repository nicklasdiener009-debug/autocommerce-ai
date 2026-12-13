import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212141500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "ac_invoice" ("id" text not null, "store_id" text not null, "order_id" text not null, "seller_key" text not null, "series" text check ("series" in ('invoice', 'credit_note')) not null, "number" integer not null, "number_text" text not null, "original_invoice_id" text null, "refund_request_id" text null, "currency" text not null, "locale" text not null, "gross_minor" integer not null, "issued_at" timestamptz not null, "document" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ac_invoice_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ac_invoice_deleted_at" ON "ac_invoice" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_ac_invoice_seller_series_number" ON "ac_invoice" ("seller_key", "series", "number") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_ac_invoice_order_invoice" ON "ac_invoice" ("order_id") WHERE deleted_at IS NULL AND series = 'invoice';`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_ac_invoice_refund_request" ON "ac_invoice" ("refund_request_id") WHERE deleted_at IS NULL AND refund_request_id IS NOT NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ac_invoice_store_id_order_id" ON "ac_invoice" ("store_id", "order_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `alter table "ac_invoice" add constraint "ac_invoice_number_positive" check ("number" >= 1);`
    )

    this.addSql(
      `create table if not exists "ac_invoice_counter" ("id" text not null, "seller_key" text not null, "series" text check ("series" in ('invoice', 'credit_note')) not null, "last_number" integer not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ac_invoice_counter_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ac_invoice_counter_deleted_at" ON "ac_invoice_counter" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_ac_invoice_counter_seller_series" ON "ac_invoice_counter" ("seller_key", "series") WHERE deleted_at IS NULL;`
    )

    // Invoices are append-only (UPDATE, DELETE, TRUNCATE refused).
    this.addSql(
      `create or replace function "ac_invoice_append_only"() returns trigger language plpgsql as $$ begin raise exception 'ac_invoice_append_only: % is not allowed', TG_OP; end $$;`
    )
    this.addSql(
      `drop trigger if exists "ac_invoice_append_only" on "ac_invoice";`
    )
    this.addSql(
      `create trigger "ac_invoice_append_only" before update or delete on "ac_invoice" for each row execute function "ac_invoice_append_only"();`
    )
    this.addSql(
      `drop trigger if exists "ac_invoice_no_truncate" on "ac_invoice";`
    )
    this.addSql(
      `create trigger "ac_invoice_no_truncate" before truncate on "ac_invoice" for each statement execute function "ac_invoice_append_only"();`
    )

    // An invoice must carry exactly the number the counter holds.
    this.addSql(
      `create or replace function "ac_invoice_number_check"() returns trigger language plpgsql as $$ declare c integer; begin select "last_number" into c from "ac_invoice_counter" where "seller_key" = NEW."seller_key" and "series" = NEW."series" and "deleted_at" is null; if c is null or c <> NEW."number" then raise exception 'ac_invoice_number_check: number % is not the counter value', NEW."number"; end if; return NEW; end $$;`
    )
    this.addSql(
      `drop trigger if exists "ac_invoice_number_check" on "ac_invoice";`
    )
    this.addSql(
      `create trigger "ac_invoice_number_check" before insert on "ac_invoice" for each row execute function "ac_invoice_number_check"();`
    )

    // The counter moves in +1 steps only, is never deleted, and every counter
    // value must have its invoice by commit time (no skipped number).
    this.addSql(
      `create or replace function "ac_invoice_counter_guard"() returns trigger language plpgsql as $$ begin if TG_OP = 'DELETE' or TG_OP = 'TRUNCATE' then raise exception 'ac_invoice_counter_guard: % is not allowed', TG_OP; end if; if TG_OP = 'INSERT' and NEW."last_number" <> 1 then raise exception 'ac_invoice_counter_guard: a counter starts at 1'; end if; if TG_OP = 'UPDATE' and (NEW."last_number" <> OLD."last_number" + 1 or NEW."seller_key" <> OLD."seller_key" or NEW."series" <> OLD."series") then raise exception 'ac_invoice_counter_guard: the counter moves by +1 only'; end if; return NEW; end $$;`
    )
    this.addSql(
      `drop trigger if exists "ac_invoice_counter_guard" on "ac_invoice_counter";`
    )
    this.addSql(
      `create trigger "ac_invoice_counter_guard" before insert or update or delete on "ac_invoice_counter" for each row execute function "ac_invoice_counter_guard"();`
    )
    this.addSql(
      `drop trigger if exists "ac_invoice_counter_no_truncate" on "ac_invoice_counter";`
    )
    this.addSql(
      `create trigger "ac_invoice_counter_no_truncate" before truncate on "ac_invoice_counter" for each statement execute function "ac_invoice_counter_guard"();`
    )
    this.addSql(
      `create or replace function "ac_invoice_counter_has_invoice"() returns trigger language plpgsql as $$ begin if not exists (select 1 from "ac_invoice" where "seller_key" = NEW."seller_key" and "series" = NEW."series" and "number" = NEW."last_number") then raise exception 'ac_invoice_counter_has_invoice: number % has no invoice', NEW."last_number"; end if; return NULL; end $$;`
    )
    this.addSql(
      `drop trigger if exists "ac_invoice_counter_has_invoice" on "ac_invoice_counter";`
    )
    this.addSql(
      `create constraint trigger "ac_invoice_counter_has_invoice" after insert or update on "ac_invoice_counter" deferrable initially deferred for each row execute function "ac_invoice_counter_has_invoice"();`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "ac_invoice" cascade;`)
    this.addSql(`drop table if exists "ac_invoice_counter" cascade;`)
    this.addSql(`drop function if exists "ac_invoice_append_only"();`)
    this.addSql(`drop function if exists "ac_invoice_number_check"();`)
    this.addSql(`drop function if exists "ac_invoice_counter_guard"();`)
    this.addSql(`drop function if exists "ac_invoice_counter_has_invoice"();`)
  }
}
