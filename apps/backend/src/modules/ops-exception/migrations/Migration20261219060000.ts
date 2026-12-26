import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** B170-03: kind "withdrawal" (online withdrawal that needs a human follow-up). */
const BASE =
  "'payment_uncertain', 'supplier_submission_uncertain', 'supplier_rejected', 'no_eligible_supplier', 'inventory_shortage', 'price_changed', 'shipment_delayed', 'tracking_missing', 'cancellation_conflict', 'refund_failed', 'reconciliation_discrepancy', 'risk_review', 'governance_denied', 'budget_overrun', 'operating_cycle_failed'"

export class Migration20261219060000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "ops_exception" drop constraint if exists "ops_exception_kind_check";`
    )
    this.addSql(
      `alter table if exists "ops_exception" add constraint "ops_exception_kind_check" check("kind" in (${BASE}, 'withdrawal'));`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "ops_exception" drop constraint if exists "ops_exception_kind_check";`
    )
    this.addSql(
      `alter table if exists "ops_exception" add constraint "ops_exception_kind_check" check("kind" in (${BASE}));`
    )
  }
}
