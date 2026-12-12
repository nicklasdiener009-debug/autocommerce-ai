import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211182954 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "post_purchase_transition" ("id" text not null, "subject_type" text check ("subject_type" in ('refund_request', 'return_request')) not null, "subject_id" text not null, "store_id" text not null, "from_status" text null, "to_status" text not null, "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) not null, "actor_id" text not null, "reason_code" text not null, "evidence_ref" text null, "at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "post_purchase_transition_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_post_purchase_transition_deleted_at" ON "post_purchase_transition" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_post_purchase_transition_subject_type_subject_id_at" ON "post_purchase_transition" ("subject_type", "subject_id", "at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "refund_request" ("id" text not null, "store_id" text not null, "order_id" text not null, "return_request_id" text null, "payment_id" text not null, "provider_id" text not null, "provider_payment_ref" text null, "currency" text not null, "amount_minor" integer not null, "reason_code" text check ("reason_code" in ('customer_return', 'order_cancelled', 'not_delivered', 'damaged', 'wrong_item', 'duplicate_charge', 'goodwill', 'other')) not null, "status" text check ("status" in ('requested', 'awaiting_approval', 'approved', 'submitted', 'succeeded', 'failed', 'cancelled')) not null default 'requested', "idempotency_key" text not null, "request_hash" text not null, "requested_by_type" text check ("requested_by_type" in ('admin', 'system', 'agent')) not null, "requested_by_id" text not null, "attempt" integer not null default 0, "attempt_state" text check ("attempt_state" in ('sent', 'pending', 'uncertain', 'succeeded', 'failed', 'mismatch')) null, "outcome_code" text null, "governance_key" text null, "policy_version" text null, "approval_request_id" text null, "approval_id" text null, "provider_refund_id" text null, "provider_status" text null, "sent_at" timestamptz null, "succeeded_at" timestamptz null, "ledger_entry_id" text null, "governance_confirmed_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "refund_request_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_refund_request_deleted_at" ON "refund_request" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_refund_request_idempotency_key" ON "refund_request" ("idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_refund_request_store_id_order_id_status" ON "refund_request" ("store_id", "order_id", "status") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "return_request" ("id" text not null, "store_id" text not null, "order_id" text not null, "market" text null, "status" text check ("status" in ('requested', 'under_review', 'authorised', 'rejected', 'escalated', 'in_transit', 'received', 'closed', 'cancelled')) not null default 'requested', "reason_code" text check ("reason_code" in ('changed_mind', 'damaged', 'defective', 'wrong_item', 'not_as_described', 'late_delivery', 'other')) not null, "lines" jsonb not null, "policy" jsonb not null, "policy_source" text not null, "evaluation" jsonb not null, "supplier_return_required" boolean not null, "supplier_requirements" jsonb not null, "supplier_return_ref" text null, "refund_request_id" text null, "idempotency_key" text not null, "requested_by_type" text check ("requested_by_type" in ('admin', 'system', 'agent')) not null, "requested_by_id" text not null, "approval_id" text null, "received_at" timestamptz null, "closed_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "return_request_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_return_request_deleted_at" ON "return_request" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_return_request_idempotency_key" ON "return_request" ("idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_return_request_store_id_order_id_status" ON "return_request" ("store_id", "order_id", "status") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "risk_assessment" ("id" text not null, "store_id" text not null, "order_id" text not null, "rule_version" text not null, "score" integer not null, "level" text check ("level" in ('low', 'medium', 'high')) not null, "decision" text check ("decision" in ('pass', 'risk_review')) not null, "reasons" jsonb not null, "facts" jsonb not null, "facts_hash" text not null, "idempotency_key" text not null, "exception_id" text null, "assessed_by_type" text check ("assessed_by_type" in ('admin', 'system', 'agent')) not null, "assessed_by_id" text not null, "assessed_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "risk_assessment_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_risk_assessment_deleted_at" ON "risk_assessment" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_risk_assessment_idempotency_key" ON "risk_assessment" ("idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_risk_assessment_store_id_order_id" ON "risk_assessment" ("store_id", "order_id") WHERE deleted_at IS NULL;`
    )

    // Money is a positive integer of minor units; attempts never go negative.
    this.addSql(
      `alter table "refund_request" add constraint "refund_request_amount_positive" check ("amount_minor" > 0 and "attempt" >= 0);`
    )

    // Transition history is append-only (commerce-operations.md 4.1).
    this.addSql(
      `create or replace function "post_purchase_transition_append_only"() returns trigger language plpgsql as $$ begin raise exception 'post_purchase_transition_append_only: % is not allowed', TG_OP; end $$;`
    )
    this.addSql(
      `drop trigger if exists "post_purchase_transition_append_only" on "post_purchase_transition";`
    )
    this.addSql(
      `create trigger "post_purchase_transition_append_only" before update or delete on "post_purchase_transition" for each row execute function "post_purchase_transition_append_only"();`
    )
    this.addSql(
      `drop trigger if exists "post_purchase_transition_no_truncate" on "post_purchase_transition";`
    )
    this.addSql(
      `create trigger "post_purchase_transition_no_truncate" before truncate on "post_purchase_transition" for each statement execute function "post_purchase_transition_append_only"();`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "post_purchase_transition" cascade;`)

    this.addSql(`drop table if exists "refund_request" cascade;`)

    this.addSql(`drop table if exists "return_request" cascade;`)

    this.addSql(`drop table if exists "risk_assessment" cascade;`)

    this.addSql(
      `drop function if exists "post_purchase_transition_append_only"();`
    )
  }
}
