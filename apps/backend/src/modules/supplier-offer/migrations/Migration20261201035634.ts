import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261201035634 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "supplier_offer" drop constraint if exists "supplier_offer_supplier_id_external_variant_id_unique";`
    )
    this.addSql(
      `create table if not exists "supplier_cost_history" ("id" text not null, "supplier_id" text not null, "offer_id" text not null, "external_variant_id" text not null, "old_currency" text null, "old_amount_minor" text null, "new_currency" text not null, "new_amount_minor" text not null, "change_bp" text null, "cost_includes_vat" boolean not null, "source_updated_at" timestamptz null, "source_sequence" text null, "run_id" text not null, "reason" text check ("reason" in ('run', 'accepted')) not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_cost_history_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_cost_history_deleted_at" ON "supplier_cost_history" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_cost_history_offer_id_created_at" ON "supplier_cost_history" ("offer_id", "created_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_cost_history_supplier_id_created_at" ON "supplier_cost_history" ("supplier_id", "created_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_offer" ("id" text not null, "supplier_id" text not null, "external_variant_id" text not null, "variant_id" text null, "product_id" text null, "stock_state" text check ("stock_state" in ('in_stock', 'out_of_stock', 'backordered', 'preorder', 'discontinued', 'unknown')) null, "stock_quantity" integer null, "stock_source_updated_at" timestamptz null, "stock_source_sequence" text null, "stock_order_at" timestamptz null, "stock_observed_at" timestamptz null, "stock_run_id" text null, "stock_level_sequence" text null, "stock_level_order_at" timestamptz null, "stock_stale" boolean not null default false, "cost_currency" text null, "cost_amount_minor" text null, "cost_includes_vat" boolean null, "cost_source_updated_at" timestamptz null, "cost_source_sequence" text null, "cost_order_at" timestamptz null, "cost_observed_at" timestamptz null, "cost_run_id" text null, "previous_cost_amount_minor" text null, "previous_cost_currency" text null, "cost_status" text check ("cost_status" in ('valid', 'invalid', 'missing', 'stale')) null, "cost_baseline_currency" text null, "cost_baseline_amount_minor" text null, "rrp_currency" text null, "rrp_amount_minor" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_offer_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_offer_deleted_at" ON "supplier_offer" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_offer_supplier_id_external_variant_id_unique" ON "supplier_offer" ("supplier_id", "external_variant_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_offer_supplier_id_stock_observed_at" ON "supplier_offer" ("supplier_id", "stock_observed_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_offer_supplier_id_cost_observed_at" ON "supplier_offer" ("supplier_id", "cost_observed_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_offer_variant_id" ON "supplier_offer" ("variant_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_price_alert" ("id" text not null, "supplier_id" text not null, "offer_id" text not null, "external_variant_id" text not null, "variant_id" text null, "type" text check ("type" in ('cost_increase', 'cost_decrease', 'cost_change_over_threshold', 'currency_changed', 'cost_missing', 'cost_invalid', 'cost_stale')) not null, "status" text check ("status" in ('open', 'acknowledged')) not null default 'open', "old_currency" text null, "old_amount_minor" text null, "new_currency" text null, "new_amount_minor" text null, "change_bp" text null, "pending" jsonb null, "code" text null, "run_id" text null, "resolution" text check ("resolution" in ('accepted', 'rejected', 'superseded', 'noted')) null, "acknowledged_at" timestamptz null, "acknowledged_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_price_alert_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_price_alert_deleted_at" ON "supplier_price_alert" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_price_alert_supplier_id_status" ON "supplier_price_alert" ("supplier_id", "status") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_price_alert_offer_id_status" ON "supplier_price_alert" ("offer_id", "status") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "supplier_cost_history" cascade;`)

    this.addSql(`drop table if exists "supplier_offer" cascade;`)

    this.addSql(`drop table if exists "supplier_price_alert" cascade;`)
  }
}
