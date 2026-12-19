import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** B124-07 (GDPR G5): count of order e-mails anonymised per retention run. */
export class Migration20261212200000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "retention_run" add column if not exists "order_emails_anonymised" integer not null default 0;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "retention_run" drop column if exists "order_emails_anonymised";`
    )
  }
}
