import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/**
 * SEC-0915-57: a per-call governance counter on the refund request. Every
 * authorize call claims the next number, so its idempotency key is never
 * reused and a stored allow is never replayed.
 */
export class Migration20261212040500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "refund_request" add column if not exists "governance_seq" integer not null default 0;`
    )
    // migration-safety: constraint on a pre-launch table (no production rows, migrations not released); validation scans an empty or demo-sized table
    this.addSql(
      `alter table "refund_request" add constraint "refund_request_governance_seq_nonnegative" check ("governance_seq" >= 0);`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "refund_request" drop constraint if exists "refund_request_governance_seq_nonnegative";`
    )
    this.addSql(
      `alter table if exists "refund_request" drop column if exists "governance_seq";`
    )
  }
}
