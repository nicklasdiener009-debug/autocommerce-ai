import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261127140655 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "ac_payment_check" ("id" text not null, "outcome" text not null, "final" boolean not null default false, "checks" integer not null default 0, "checked_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ac_payment_check_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ac_payment_check_deleted_at" ON "ac_payment_check" ("deleted_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "ac_payment_check" cascade;`)
  }
}
