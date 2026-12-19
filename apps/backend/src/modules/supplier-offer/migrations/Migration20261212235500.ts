import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** B130-08: held supplier stock feeds (`stock_mass_zero`). */
export class Migration20261212235500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "supplier_stock_hold" ("id" text not null, "supplier_id" text not null, "status" text check ("status" in ('open', 'acknowledged', 'closed')) not null default 'open', "resolution" text check ("resolution" in ('applied_after_ack', 'applied_repeat_feed', 'superseded')) null, "fingerprint" text not null, "run_id" text not null, "previously_in_stock" integer not null, "would_zero" integer not null, "threshold_bp" integer not null, "min_skus" integer not null, "acknowledged_at" timestamptz null, "acknowledged_by" text null, "closed_run_id" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_stock_hold_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_stock_hold_deleted_at" ON "supplier_stock_hold" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_stock_hold_active_unique" ON "supplier_stock_hold" ("supplier_id") WHERE status IN ('open', 'acknowledged') AND deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_stock_hold_supplier_id_status" ON "supplier_stock_hold" ("supplier_id", "status") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "supplier_stock_hold" cascade;`)
  }
}
