import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** PROMPT-008 per-store measurement switch (product-lifecycle.md 8.1). */
export class Migration20261211180000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "store_profile" add column if not exists "measurement_cart_counts_enabled" boolean not null default false;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "store_profile" drop column if exists "measurement_cart_counts_enabled";`
    )
  }
}
