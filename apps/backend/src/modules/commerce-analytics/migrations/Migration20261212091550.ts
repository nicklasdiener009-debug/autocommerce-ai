import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212091550 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "measurement_order_refund" drop constraint if exists "measurement_order_refund_store_id_idempotency_key_unique";`
    )
    this.addSql(
      `create table if not exists "measurement_order_refund" ("id" text not null, "store_id" text not null, "order_id" text not null, "gross_refund_minor" text not null, "idempotency_key" text not null, "request_hash" text not null, "source_note_code" text check ("source_note_code" in ('invoice', 'stripe_dashboard', 'carrier_invoice', 'estimate', 'correction')) not null, "entered_by" text not null, "entered_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "measurement_order_refund_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_measurement_order_refund_deleted_at" ON "measurement_order_refund" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_measurement_order_refund_store_id_idempotency_key_unique" ON "measurement_order_refund" ("store_id", "idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_measurement_order_refund_store_id_order_id_entered_at" ON "measurement_order_refund" ("store_id", "order_id", "entered_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "measurement_order_refund" cascade;`)
  }
}
