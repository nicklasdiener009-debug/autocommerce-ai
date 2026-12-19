import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** B170-01 (IR-200 L6): count of Stripe dead-letter bodies redacted per run. */
export class Migration20261219060000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "retention_run" add column if not exists "webhook_letters_redacted" integer not null default 0;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "retention_run" drop column if exists "webhook_letters_redacted";`
    )
  }
}
