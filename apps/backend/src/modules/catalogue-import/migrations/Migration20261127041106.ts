import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261127041106 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "catalogue_import_run" ("id" text not null, "source_id" text not null, "mode" text check ("mode" in ('preview', 'apply')) not null, "status" text check ("status" in ('completed', 'partial', 'failed')) not null, "started_at" timestamptz not null, "finished_at" timestamptz not null, "file_sha256" text not null, "counts" jsonb not null, "report" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "catalogue_import_run_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_catalogue_import_run_deleted_at" ON "catalogue_import_run" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_catalogue_import_run_source_id_started_at" ON "catalogue_import_run" ("source_id", "started_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "catalogue_import_run" cascade;`)
  }
}
