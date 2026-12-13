import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212090500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "retention_run" ("id" text not null, "mode" text check ("mode" in ('dry', 'on')) not null, "contacts_erased" integer not null default 0, "support_messages_redacted" integer not null default 0, "privacy_details_cleared" integer not null default 0, "failed_steps" integer not null default 0, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "retention_run_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_retention_run_deleted_at" ON "retention_run" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    // Indexes for the sweep predicates (support_case is another module's table).
    // migration-safety: index on a pre-launch table (no production rows, migrations not released); CONCURRENTLY cannot run in Medusa's migration transaction
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_intake_contact_created_at_live" ON "intake_contact" ("created_at") WHERE deleted_at IS NULL AND erased_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "retention_run" cascade;`)
    this.addSql(`drop index if exists "IDX_intake_contact_created_at_live";`)
  }
}
