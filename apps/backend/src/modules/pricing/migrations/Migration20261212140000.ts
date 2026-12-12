import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212140000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "pricing_alert_ack" ("id" text not null, "store_id" text not null, "alert_id" text not null, "acknowledged_by" text not null, "acknowledged_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pricing_alert_ack_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_pricing_alert_ack_deleted_at" ON "pricing_alert_ack" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pricing_alert_ack_alert_id_unique" ON "pricing_alert_ack" ("alert_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_pricing_alert_ack_store_id" ON "pricing_alert_ack" ("store_id") WHERE deleted_at IS NULL;`
    )
    // Append only, like the other pricing records.
    const t = "pricing_alert_ack"
    this.addSql(`drop trigger if exists "${t}_insert_only" on "${t}";`)
    this.addSql(
      `create trigger "${t}_insert_only" before update or delete on "${t}" for each row execute function "pricing_insert_only"();`
    )
    this.addSql(`drop trigger if exists "${t}_no_truncate" on "${t}";`)
    this.addSql(
      `create trigger "${t}_no_truncate" before truncate on "${t}" for each statement execute function "pricing_insert_only"();`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "pricing_alert_ack" cascade;`)
  }
}
