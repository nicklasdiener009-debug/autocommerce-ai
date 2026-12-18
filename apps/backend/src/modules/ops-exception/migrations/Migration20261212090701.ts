import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212090701 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "ops_alert_kv" ("id" text not null, "value" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ops_alert_kv_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ops_alert_kv_deleted_at" ON "ops_alert_kv" ("deleted_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "ops_job_failure" ("id" text not null, "job" text not null, "at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ops_job_failure_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ops_job_failure_deleted_at" ON "ops_job_failure" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ops_job_failure_job_at" ON "ops_job_failure" ("job", "at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "ops_alert_kv" cascade;`)

    this.addSql(`drop table if exists "ops_job_failure" cascade;`)
  }
}
