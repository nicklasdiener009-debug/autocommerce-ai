import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** B115-03: an event's wake-up survives a release of a lease held meanwhile (IR-W2-97 M1). */
export class Migration20261212193000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "order_ops" add column if not exists "wake_requested_at" timestamptz null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "order_ops" drop column if exists "wake_requested_at";`
    )
  }
}
