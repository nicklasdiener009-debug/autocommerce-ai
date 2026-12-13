import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211224203 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "ops_exception" drop constraint if exists "ops_exception_kind_check";`
    )

    // migration-safety: constraint on a pre-launch table (no production rows, migrations not released); validation scans an empty or demo-sized table
    this.addSql(
      `alter table if exists "ops_exception" add constraint "ops_exception_kind_check" check("kind" in ('payment_uncertain', 'supplier_submission_uncertain', 'supplier_rejected', 'no_eligible_supplier', 'inventory_shortage', 'price_changed', 'shipment_delayed', 'tracking_missing', 'cancellation_conflict', 'refund_failed', 'reconciliation_discrepancy', 'risk_review', 'governance_denied', 'budget_overrun', 'operating_cycle_failed'));`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "ops_exception" drop constraint if exists "ops_exception_kind_check";`
    )

    this.addSql(
      `alter table if exists "ops_exception" add constraint "ops_exception_kind_check" check("kind" in ('payment_uncertain', 'supplier_submission_uncertain', 'supplier_rejected', 'no_eligible_supplier', 'inventory_shortage', 'price_changed', 'shipment_delayed', 'tracking_missing', 'cancellation_conflict', 'refund_failed', 'reconciliation_discrepancy', 'risk_review', 'governance_denied', 'budget_overrun'));`
    )
  }
}
