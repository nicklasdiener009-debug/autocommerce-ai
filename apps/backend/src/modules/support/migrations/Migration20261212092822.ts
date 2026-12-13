import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212092822 extends Migration {
  override async up(): Promise<void> {
    // migration-safety: index on a pre-launch table (no production rows, migrations not released); CONCURRENTLY cannot run in Medusa's migration transaction
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_support_case_status_created_at" ON "support_case" ("status", "created_at") WHERE deleted_at IS NULL;`
    )
    // migration-safety: index on a pre-launch table (no production rows, migrations not released); CONCURRENTLY cannot run in Medusa's migration transaction
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_support_case_status_updated_at" ON "support_case" ("status", "updated_at") WHERE deleted_at IS NULL;`
    )
    // migration-safety: index on a pre-launch table (no production rows, migrations not released); CONCURRENTLY cannot run in Medusa's migration transaction
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_support_case_store_id_sender_email_hash" ON "support_case" ("store_id", "sender_email_hash") WHERE sender_email_hash IS NOT NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_support_case_status_created_at";`)
    this.addSql(`drop index if exists "IDX_support_case_status_updated_at";`)
    this.addSql(
      `drop index if exists "IDX_support_case_store_id_sender_email_hash";`
    )
  }
}
