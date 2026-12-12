import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** Who switched publication, and when (AG-007-15, S-05). */
export class Migration20261211210000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "store_profile" add column if not exists "publication_enabled_by" text null, add column if not exists "publication_enabled_at" timestamptz null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "store_profile" drop column if exists "publication_enabled_by", drop column if exists "publication_enabled_at";`
    )
  }
}
