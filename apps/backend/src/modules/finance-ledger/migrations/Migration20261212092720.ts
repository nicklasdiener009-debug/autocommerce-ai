import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212092720 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_financial_entry_store_id_supplier_order_id" ON "financial_entry" ("store_id", "supplier_order_id") WHERE supplier_order_id IS NOT NULL AND deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `drop index if exists "IDX_financial_entry_store_id_supplier_order_id";`
    )
  }
}
