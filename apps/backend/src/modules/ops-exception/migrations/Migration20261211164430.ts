import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211164430 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "ops_exception" ("id" text not null, "kind" text check ("kind" in ('payment_uncertain', 'supplier_submission_uncertain', 'supplier_rejected', 'no_eligible_supplier', 'inventory_shortage', 'price_changed', 'shipment_delayed', 'tracking_missing', 'cancellation_conflict', 'refund_failed', 'reconciliation_discrepancy', 'risk_review', 'governance_denied', 'budget_overrun')) not null, "severity" text check ("severity" in ('low', 'medium', 'high', 'critical')) not null, "store_id" text not null, "order_id" text null, "subject_type" text not null, "subject_id" text not null, "dedupe_key" text not null, "status" text check ("status" in ('open', 'in_progress', 'waiting_approval', 'resolved', 'dismissed')) not null default 'open', "reason_code" text not null, "evidence" jsonb not null, "responsible_role" text not null, "recommended_action" text not null, "retry_eligible" boolean not null, "attempts" integer not null default 0, "max_attempts" integer not null default 3, "next_attempt_at" timestamptz null, "approval_required" boolean not null, "resolved_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ops_exception_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ops_exception_deleted_at" ON "ops_exception" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_ops_exception_dedupe_open" ON "ops_exception" ("dedupe_key") WHERE status NOT IN ('resolved', 'dismissed') AND deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ops_exception_store_id_status_kind" ON "ops_exception" ("store_id", "status", "kind") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "ops_exception_event" ("id" text not null, "exception_id" text not null, "at" timestamptz not null, "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) not null, "actor_id" text not null, "action" text check ("action" in ('opened', 'note', 'retry', 'escalated', 'resolved', 'dismissed', 'reopened')) not null, "note_code" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ops_exception_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ops_exception_event_deleted_at" ON "ops_exception_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ops_exception_event_exception_id_at" ON "ops_exception_event" ("exception_id", "at") WHERE deleted_at IS NULL;`
    )

    // Exception history is append-only (commerce-operations.md 4.6).
    this.addSql(
      `create or replace function "ops_exception_event_append_only"() returns trigger language plpgsql as $$ begin raise exception 'ops_exception_event_append_only: % is not allowed', TG_OP; end $$;`
    )
    this.addSql(
      `drop trigger if exists "ops_exception_event_append_only" on "ops_exception_event";`
    )
    this.addSql(
      `create trigger "ops_exception_event_append_only" before update or delete on "ops_exception_event" for each row execute function "ops_exception_event_append_only"();`
    )
    this.addSql(
      `drop trigger if exists "ops_exception_event_no_truncate" on "ops_exception_event";`
    )
    this.addSql(
      `create trigger "ops_exception_event_no_truncate" before truncate on "ops_exception_event" for each statement execute function "ops_exception_event_append_only"();`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "ops_exception" cascade;`)

    this.addSql(`drop table if exists "ops_exception_event" cascade;`)

    this.addSql(`drop function if exists "ops_exception_event_append_only"();`)
  }
}
