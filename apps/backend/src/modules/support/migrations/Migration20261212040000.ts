import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/**
 * Sender check (contract 5.4 amendment, AG-010-04 round 4): a hash of the
 * sender's e-mail on the case, and whether it matches the verified order.
 */
export class Migration20261212040000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "support_case" add column if not exists "sender_email_hash" text null, add column if not exists "sender_matches_order" boolean null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "support_case" drop column if exists "sender_email_hash", drop column if exists "sender_matches_order";`
    )
  }
}
