import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/**
 * AG-008-06: chargebacks in recon-v1 and the `chargeback_reversal` entry
 * kind (commerce-operations.md 4.7.1). `down` puts the narrower checks back
 * as NOT VALID, so it still runs once rows use the new values (existing
 * rows are kept and not checked; new rows are).
 */
const CODES_V1 = [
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
const CODES_ADDED = [
  "chargebacks_exceed_captures",
  "chargeback_reversal_unmatched",
]
const KINDS_V1 = [
  "customer_capture_ref",
  "customer_refund_ref",
  "payment_fee",
  "supplier_cost",
  "supplier_shipping",
  "supplier_refund",
  "chargeback",
  "adjustment",
  "correction",
]
const KINDS_NOW = [
  "customer_capture_ref",
  "customer_refund_ref",
  "payment_fee",
  "supplier_cost",
  "supplier_shipping",
  "supplier_refund",
  "chargeback",
  "chargeback_reversal",
  "adjustment",
  "correction",
]

const list = (xs: string[]) => xs.map((x) => `'${x}'`).join(", ")
const drop = (table: string, column: string) =>
  `alter table if exists "${table}" drop constraint if exists "${table}_${column}_check";`
const add = (
  table: string,
  column: string,
  values: string[],
  notValid = false
) =>
  `alter table if exists "${table}" add constraint "${table}_${column}_check" check("${column}" in (${list(values)}))${notValid ? " not valid" : ""};`

export class Migration20261212091500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(drop("reconciliation_discrepancy", "code"))
    this.addSql(
      add("reconciliation_discrepancy", "code", [...CODES_V1, ...CODES_ADDED])
    )
    this.addSql(drop("financial_entry", "kind"))
    this.addSql(add("financial_entry", "kind", KINDS_NOW))
  }

  override async down(): Promise<void> {
    this.addSql(drop("reconciliation_discrepancy", "code"))
    this.addSql(add("reconciliation_discrepancy", "code", CODES_V1, true))
    this.addSql(drop("financial_entry", "kind"))
    this.addSql(add("financial_entry", "kind", KINDS_V1, true))
  }
}
