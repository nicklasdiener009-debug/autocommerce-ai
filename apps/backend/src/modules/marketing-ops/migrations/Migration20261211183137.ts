import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211183137 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "marketing_suppression" drop constraint if exists "marketing_suppression_store_id_subject_key_unique";`
    )
    this.addSql(
      `alter table if exists "marketing_provider_conversion" drop constraint if exists "marketing_provider_conversion_store_id_idempotency_key_unique";`
    )
    this.addSql(
      `alter table if exists "marketing_plan" drop constraint if exists "marketing_plan_store_id_idempotency_key_unique";`
    )
    this.addSql(
      `alter table if exists "marketing_campaign" drop constraint if exists "marketing_campaign_provider_key_unique";`
    )
    this.addSql(
      `alter table if exists "marketing_campaign" drop constraint if exists "marketing_campaign_store_id_idempotency_key_unique";`
    )
    this.addSql(
      `create table if not exists "marketing_campaign" ("id" text not null, "store_id" text not null, "plan_id" text not null, "channel" text not null, "market" text not null, "name" text not null, "status" text check ("status" in ('draft', 'awaiting_review', 'awaiting_approval', 'approved', 'scheduled', 'submission_pending', 'active', 'paused', 'completed', 'failed', 'reconciliation_required', 'cancelled')) not null default 'draft', "version" integer not null default 1, "provider_key" text not null, "external_campaign_ref" text null, "adapter_id" text not null, "kind" text not null default 'simulation', "daily_minor" integer not null, "currency" text not null, "start_day" text not null, "end_day" text not null, "creative_ids" jsonb not null, "audience" jsonb null, "attempts" jsonb not null, "governance_seq" integer not null default 0, "budget_versions" jsonb not null, "last_reconcile" jsonb null, "approval_request_id" text null, "reviewed_by" text null, "approved_by" text null, "approved_at" timestamptz null, "idempotency_key" text not null, "created_by" text not null, "status_changed_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "marketing_campaign_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_campaign_deleted_at" ON "marketing_campaign" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_marketing_campaign_store_id_idempotency_key_unique" ON "marketing_campaign" ("store_id", "idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_campaign_store_id_status" ON "marketing_campaign" ("store_id", "status") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_marketing_campaign_provider_key_unique" ON "marketing_campaign" ("provider_key") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "marketing_campaign_event" ("id" text not null, "store_id" text not null, "campaign_id" text not null, "type" text not null, "from_status" text null, "to_status" text null, "actor_type" text not null, "actor_id" text not null, "data" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "marketing_campaign_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_campaign_event_deleted_at" ON "marketing_campaign_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_campaign_event_campaign_id_created_at" ON "marketing_campaign_event" ("campaign_id", "created_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "marketing_consent" ("id" text not null, "store_id" text not null, "subject_key" text not null, "purpose" text check ("purpose" in ('marketing_email')) not null, "status" text check ("status" in ('pending', 'confirmed', 'withdrawn')) not null, "source" text check ("source" in ('signup_form', 'double_opt_in_confirmation', 'unsubscribe_link', 'admin_withdrawal')) not null, "token_hash" text null, "evidence_ref" text null, "recorded_by" text not null, "recorded_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "marketing_consent_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_consent_deleted_at" ON "marketing_consent" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_consent_store_id_subject_key_purpose_recorded_at" ON "marketing_consent" ("store_id", "subject_key", "purpose", "recorded_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "marketing_creative" ("id" text not null, "store_id" text not null, "plan_id" text not null, "product_id" text not null, "channel" text not null, "locale" text not null, "headline" text not null, "body" text not null, "claims" jsonb not null, "origin" text check ("origin" in ('human', 'ai_suggested')) not null, "drafted_by_type" text not null, "drafted_by_id" text not null, "source_facts" jsonb not null, "facts_hash" text not null, "check" jsonb not null, "status" text check ("status" in ('draft', 'checked', 'approved', 'rejected')) not null default 'draft', "decided_by" text null, "decided_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "marketing_creative_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_creative_deleted_at" ON "marketing_creative" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_creative_store_id_plan_id" ON "marketing_creative" ("store_id", "plan_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "marketing_plan" ("id" text not null, "store_id" text not null, "product_id" text not null, "link_id" text not null, "variant_id" text not null, "market" text not null, "objective" text not null, "channels" jsonb not null, "status" text check ("status" in ('draft', 'approved', 'retired')) not null default 'draft', "economics" jsonb not null, "validation_run_id" text not null, "kind" text not null default 'simulation', "idempotency_key" text not null, "created_by" text not null, "approved_by" text null, "approved_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "marketing_plan_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_plan_deleted_at" ON "marketing_plan" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_marketing_plan_store_id_idempotency_key_unique" ON "marketing_plan" ("store_id", "idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_plan_store_id_product_id" ON "marketing_plan" ("store_id", "product_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "marketing_proposal" ("id" text not null, "store_id" text not null, "plan_id" text not null, "campaign_id" text null, "type" text check ("type" in ('recommendation', 'experiment')) not null, "body" jsonb not null, "status" text not null default 'proposal', "created_by" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "marketing_proposal_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_proposal_deleted_at" ON "marketing_proposal" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_proposal_store_id_plan_id" ON "marketing_proposal" ("store_id", "plan_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "marketing_provider_conversion" ("id" text not null, "store_id" text not null, "campaign_id" text not null, "channel" text not null, "record_type" text check ("record_type" in ('aggregate', 'order_claim')) not null, "order_id" text null, "period_from" text null, "period_to" text null, "conversions" integer not null, "value_minor" integer not null, "currency" text not null, "kind" text not null, "source" text not null default 'provider_reported', "idempotency_key" text not null, "observed_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "marketing_provider_conversion_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_provider_conversion_deleted_at" ON "marketing_provider_conversion" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_marketing_provider_conversion_store_id_idempotency_key_unique" ON "marketing_provider_conversion" ("store_id", "idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_provider_conversion_store_id_campaign_id" ON "marketing_provider_conversion" ("store_id", "campaign_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "marketing_suppression" ("id" text not null, "store_id" text not null, "subject_key" text not null, "reason" text check ("reason" in ('unsubscribed', 'hard_bounce', 'complaint', 'admin', 'legal_request')) not null, "recorded_by" text not null, "recorded_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "marketing_suppression_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_marketing_suppression_deleted_at" ON "marketing_suppression" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_marketing_suppression_store_id_subject_key_unique" ON "marketing_suppression" ("store_id", "subject_key") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "marketing_campaign" cascade;`)

    this.addSql(`drop table if exists "marketing_campaign_event" cascade;`)

    this.addSql(`drop table if exists "marketing_consent" cascade;`)

    this.addSql(`drop table if exists "marketing_creative" cascade;`)

    this.addSql(`drop table if exists "marketing_plan" cascade;`)

    this.addSql(`drop table if exists "marketing_proposal" cascade;`)

    this.addSql(`drop table if exists "marketing_provider_conversion" cascade;`)

    this.addSql(`drop table if exists "marketing_suppression" cascade;`)
  }
}
