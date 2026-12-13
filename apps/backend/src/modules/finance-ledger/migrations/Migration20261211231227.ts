import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211231227 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "financial_entry" drop constraint if exists "financial_entry_source_check";`
    )

    // migration-safety: constraint on a pre-launch table (no production rows, migrations not released); validation scans an empty or demo-sized table
    this.addSql(
      `alter table if exists "financial_entry" add constraint "financial_entry_source_check" check("source" in ('medusa', 'stripe', 'supplier', 'admin', 'simulation', 'stripe_test'));`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "financial_entry" drop constraint if exists "financial_entry_source_check";`
    )

    this.addSql(
      `alter table if exists "financial_entry" add constraint "financial_entry_source_check" check("source" in ('medusa', 'stripe', 'supplier', 'admin', 'simulation'));`
    )
  }
}
