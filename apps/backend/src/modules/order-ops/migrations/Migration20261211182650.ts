import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211182650 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "order_ops_processed_event" drop constraint if exists "order_ops_processed_event_event_id_consumer_unique";`
    )
    this.addSql(
      `alter table if exists "order_ops_notice" drop constraint if exists "order_ops_notice_dedupe_key_unique";`
    )
    this.addSql(
      `alter table if exists "order_ops" drop constraint if exists "order_ops_order_id_unique";`
    )
    this.addSql(
      `create table if not exists "order_ops" ("id" text not null, "order_id" text not null, "store_id" text not null, "status" text check ("status" in ('received', 'payment_pending', 'payment_verified', 'eligibility_pending', 'ready_for_routing', 'routed', 'in_fulfilment', 'partially_fulfilled', 'fulfilled', 'completed', 'risk_review', 'awaiting_approval', 'blocked_by_policy', 'cancellation_requested', 'manual_intervention', 'cancelled')) not null default 'received', "recorded_status" text null, "attempts" integer not null default 0, "next_attempt_at" timestamptz null, "lease_owner" text null, "lease_until" timestamptz null, "last_reason" text null, "status_changed_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "order_ops_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_deleted_at" ON "order_ops" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_order_ops_order_id_unique" ON "order_ops" ("order_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_store_id_status" ON "order_ops" ("store_id", "status") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_status_next_attempt_at" ON "order_ops" ("status", "next_attempt_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "order_ops_job_lease" ("id" text not null, "lease_owner" text null, "lease_until" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "order_ops_job_lease_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_job_lease_deleted_at" ON "order_ops_job_lease" ("deleted_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "order_ops_notice" ("id" text not null, "order_id" text not null, "store_id" text not null, "kind" text check ("kind" in ('shipped', 'partially_shipped', 'delayed', 'delivered')) not null, "subject_ref" text not null, "dedupe_key" text not null, "status" text check ("status" in ('pending', 'sending', 'sent', 'failed', 'uncertain', 'denied', 'awaiting_approval', 'skipped')) not null default 'pending', "attempts" integer not null default 0, "next_attempt_at" timestamptz null, "lease_until" timestamptz null, "governance_key" text null, "approval_request_id" text null, "effect_mode" text null, "last_reason" text null, "sent_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "order_ops_notice_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_notice_deleted_at" ON "order_ops_notice" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_order_ops_notice_dedupe_key_unique" ON "order_ops_notice" ("dedupe_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_notice_status_next_attempt_at" ON "order_ops_notice" ("status", "next_attempt_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_notice_order_id" ON "order_ops_notice" ("order_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "order_ops_processed_event" ("id" text not null, "event_id" text not null, "consumer" text not null, "processed_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "order_ops_processed_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_processed_event_deleted_at" ON "order_ops_processed_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_order_ops_processed_event_event_id_consumer_unique" ON "order_ops_processed_event" ("event_id", "consumer") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "order_ops_transition" ("id" text not null, "order_ops_id" text not null, "order_id" text not null, "from_status" text null, "to_status" text not null, "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) not null, "actor_id" text not null, "reason_code" text not null, "evidence_ref" text null, "at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "order_ops_transition_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_transition_deleted_at" ON "order_ops_transition" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_ops_transition_order_id_at" ON "order_ops_transition" ("order_id", "at") WHERE deleted_at IS NULL;`
    )

    // Transition history is append-only (commerce-operations.md 4.1).
    this.addSql(
      `create or replace function "order_ops_transition_append_only"() returns trigger language plpgsql as $$ begin raise exception 'order_ops_transition_append_only: % is not allowed', TG_OP; end $$;`
    )
    this.addSql(
      `drop trigger if exists "order_ops_transition_append_only" on "order_ops_transition";`
    )
    this.addSql(
      `create trigger "order_ops_transition_append_only" before update or delete on "order_ops_transition" for each row execute function "order_ops_transition_append_only"();`
    )
    this.addSql(
      `drop trigger if exists "order_ops_transition_no_truncate" on "order_ops_transition";`
    )
    this.addSql(
      `create trigger "order_ops_transition_no_truncate" before truncate on "order_ops_transition" for each statement execute function "order_ops_transition_append_only"();`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "order_ops" cascade;`)

    this.addSql(`drop table if exists "order_ops_job_lease" cascade;`)

    this.addSql(`drop table if exists "order_ops_notice" cascade;`)

    this.addSql(`drop table if exists "order_ops_processed_event" cascade;`)

    this.addSql(`drop table if exists "order_ops_transition" cascade;`)
    this.addSql(`drop function if exists "order_ops_transition_append_only"();`)
  }
}
