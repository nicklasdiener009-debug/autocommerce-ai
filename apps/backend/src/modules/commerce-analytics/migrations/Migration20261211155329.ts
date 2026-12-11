import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211155329 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "measurement_entry" ("id" text not null, "kind" text check ("kind" in ('supplier_cost_minor', 'shipping_cost_minor', 'payment_fee_minor', 'refund_minor', 'refunds_checked_until')) not null, "store_id" text null, "order_id" text null, "order_line_id" text null, "value" text not null, "source_note_code" text check ("source_note_code" in ('invoice', 'stripe_dashboard', 'carrier_invoice', 'estimate', 'correction')) not null, "entered_by" text not null, "entered_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "measurement_entry_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_measurement_entry_deleted_at" ON "measurement_entry" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_measurement_entry_kind_store_id_order_line_id_entered_at" ON "measurement_entry" ("kind", "store_id", "order_line_id", "entered_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_measurement_entry_order_line_id_kind" ON "measurement_entry" ("order_line_id", "kind") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "measurement_report" ("id" text not null, "store_id" text not null, "market" text check ("market" in ('nl', 'de')) not null, "period_from" timestamptz not null, "period_to" timestamptz not null, "rule_version" text not null, "generated_at" timestamptz not null, "body" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "measurement_report_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_measurement_report_deleted_at" ON "measurement_report" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_measurement_report_store_id_market_generated_at" ON "measurement_report" ("store_id", "market", "generated_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "measurement_entry" cascade;`)

    this.addSql(`drop table if exists "measurement_report" cascade;`)
  }
}
