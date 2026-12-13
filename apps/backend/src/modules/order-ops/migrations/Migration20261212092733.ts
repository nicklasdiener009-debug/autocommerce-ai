import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212092733 extends Migration {
  override async up(): Promise<void> {
    // migration-safety: index on a pre-launch table (no production rows, migrations not released); CONCURRENTLY cannot run in Medusa's migration transaction
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_store_id_created_at" ON "order_ops" ("store_id", "created_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_order_ops_store_id_created_at";`)
  }
}
