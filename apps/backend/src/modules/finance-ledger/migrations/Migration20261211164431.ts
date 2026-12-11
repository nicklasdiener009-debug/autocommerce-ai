import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211164431 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "financial_entry" drop constraint if exists "financial_entry_idempotency_key_unique";`
    )
    this.addSql(
      `create table if not exists "financial_entry" ("id" text not null, "store_id" text not null, "order_id" text null, "supplier_order_id" text null, "refund_request_id" text null, "kind" text check ("kind" in ('customer_capture_ref', 'customer_refund_ref', 'payment_fee', 'supplier_cost', 'supplier_shipping', 'supplier_refund', 'chargeback', 'adjustment', 'correction')) not null, "amount_minor" numeric not null, "currency" text not null, "status" text check ("status" in ('estimated', 'pending', 'confirmed')) not null, "source" text check ("source" in ('medusa', 'stripe', 'supplier', 'admin', 'simulation')) not null, "source_ref" text not null, "idempotency_key" text not null, "corrects_entry_id" text null, "occurred_at" timestamptz not null, "recorded_at" timestamptz not null, "recorded_by" text not null, "raw_amount_minor" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "financial_entry_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_financial_entry_idempotency_key_unique" ON "financial_entry" ("idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_financial_entry_deleted_at" ON "financial_entry" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_financial_entry_store_id_occurred_at" ON "financial_entry" ("store_id", "occurred_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_financial_entry_store_id_order_id" ON "financial_entry" ("store_id", "order_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_financial_entry_corrects_entry_id" ON "financial_entry" ("corrects_entry_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "reconciliation_discrepancy" ("id" text not null, "run_id" text not null, "store_id" text not null, "order_id" text null, "code" text check ("code" in ('medusa_facts_missing', 'customer_currency_mismatch', 'capture_ref_mismatch', 'refunds_exceed_captures', 'refund_ref_missing', 'refund_ref_mismatch', 'refund_ref_unmatched', 'supplier_cost_missing', 'supplier_cost_currency_mismatch')) not null, "ref" text not null, "expected_minor" numeric null, "actual_minor" numeric null, "currency" text null, "details" jsonb not null, "dedupe_key" text not null, "raw_expected_minor" jsonb null, "raw_actual_minor" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "reconciliation_discrepancy_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_reconciliation_discrepancy_deleted_at" ON "reconciliation_discrepancy" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_reconciliation_discrepancy_run_id" ON "reconciliation_discrepancy" ("run_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "reconciliation_run" ("id" text not null, "store_id" text not null, "period_from" timestamptz not null, "period_to" timestamptz not null, "started_at" timestamptz not null, "finished_at" timestamptz not null, "rule_version" text not null, "summary" jsonb not null, "created_by" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "reconciliation_run_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_reconciliation_run_deleted_at" ON "reconciliation_run" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_reconciliation_run_store_id_started_at" ON "reconciliation_run" ("store_id", "started_at") WHERE deleted_at IS NULL;`
    )
    // Insert only at the database level too (commerce-operations.md 4.7):
    // any UPDATE or DELETE of a ledger or reconciliation row raises.
    this.addSql(
      `create or replace function "finance_ledger_insert_only"() returns trigger language plpgsql as $$ begin raise exception 'finance_ledger_insert_only: % on % is not allowed', TG_OP, TG_TABLE_NAME; end $$;`
    )
    for (const table of [
      "financial_entry",
      "reconciliation_run",
      "reconciliation_discrepancy",
    ]) {
      this.addSql(
        `drop trigger if exists "${table}_insert_only" on "${table}";`
      )
      this.addSql(
        `create trigger "${table}_insert_only" before update or delete on "${table}" for each row execute function "finance_ledger_insert_only"();`
      )
      this.addSql(
        `drop trigger if exists "${table}_no_truncate" on "${table}";`
      )
      this.addSql(
        `create trigger "${table}_no_truncate" before truncate on "${table}" for each statement execute function "finance_ledger_insert_only"();`
      )
    }
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "financial_entry" cascade;`)

    this.addSql(`drop table if exists "reconciliation_discrepancy" cascade;`)

    this.addSql(`drop table if exists "reconciliation_run" cascade;`)

    this.addSql(`drop function if exists "finance_ledger_insert_only"();`)
  }
}
