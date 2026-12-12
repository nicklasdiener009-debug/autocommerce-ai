import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212092733 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_store_id_created_at" ON "order_ops" ("store_id", "created_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_order_ops_store_id_created_at";`)
  }
}
