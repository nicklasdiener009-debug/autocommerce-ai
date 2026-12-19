import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** B169-09: optional per-supplier return address (nullable, no backfill). */
export class Migration20261219060000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "supplier" add column if not exists "return_info" jsonb null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "supplier" drop column if exists "return_info";`
    )
  }
}
