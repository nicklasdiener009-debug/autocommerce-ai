import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212092724 extends Migration {
  override async up(): Promise<void> {
    // migration-safety: index on a pre-launch table (no production rows, migrations not released); CONCURRENTLY cannot run in Medusa's migration transaction
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_shipment_supplier_order_id" ON "shipment" ("supplier_order_id") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_shipment_supplier_order_id";`)
  }
}
