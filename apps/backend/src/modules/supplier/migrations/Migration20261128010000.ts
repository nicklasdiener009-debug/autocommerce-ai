import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261128010000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "supplier" ("id" text not null, "name" text not null, "integration_type" text check ("integration_type" in ('csv_feed', 'json_feed', 'rest_api')) not null, "status" text check ("status" in ('configured', 'active', 'paused', 'failing', 'disabled')) not null default 'configured', "external_account_ref" text null, "feed" jsonb not null, "auth" jsonb not null, "markets" jsonb not null, "currencies" jsonb not null, "categories" jsonb not null, "capabilities" jsonb not null, "mapping" jsonb not null, "rate_limit" jsonb not null, "schedule" jsonb not null, "health" text check ("health" in ('healthy', 'degraded', 'failing', 'unknown')) not null default 'unknown', "last_attempted_sync_at" jsonb not null, "last_successful_sync_at" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_deleted_at" ON "supplier" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_status" ON "supplier" ("status") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "supplier" cascade;`)
  }
}
