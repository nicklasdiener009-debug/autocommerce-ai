import { Migration } from "@medusajs/framework/mikro-orm/migrations"

const V1 = [
  "medusa_facts_missing",
  "customer_currency_mismatch",
  "capture_ref_mismatch",
  "refunds_exceed_captures",
  "refund_ref_missing",
  "refund_ref_mismatch",
  "refund_ref_unmatched",
  "supplier_cost_missing",
  "supplier_cost_currency_mismatch",
]
// AG-008-06: chargebacks in recon-v1 (commerce-operations.md 4.7.1).
const ADDED = ["chargebacks_exceed_captures", "chargeback_reversal_unmatched"]

const check = (codes: string[]) =>
  `alter table if exists "reconciliation_discrepancy" add constraint "reconciliation_discrepancy_code_check" check("code" in (${codes
    .map((c) => `'${c}'`)
    .join(", ")}));`
const drop = `alter table if exists "reconciliation_discrepancy" drop constraint if exists "reconciliation_discrepancy_code_check";`

export class Migration20261212091500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(drop)
    this.addSql(check([...V1, ...ADDED]))
  }

  override async down(): Promise<void> {
    this.addSql(drop)
    this.addSql(check(V1))
  }
}
