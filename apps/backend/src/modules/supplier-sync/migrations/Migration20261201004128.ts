import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261201004128 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "supplier_sync_run" add column if not exists "derived_results" jsonb null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "supplier_sync_run" drop column if exists "derived_results";`
    )
  }
}
