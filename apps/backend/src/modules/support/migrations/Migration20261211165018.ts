import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211165018 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "knowledge_item" ("id" text not null, "key" text not null, "store_id" text null, "market" text null, "language" text check ("language" in ('nl', 'de', 'en')) not null, "version" integer not null, "status" text check ("status" in ('draft', 'approved', 'retired')) not null default 'draft', "body" text not null, "source" text not null, "owner" text not null, "effective_from" timestamptz not null, "review_by" timestamptz null, "approved_by" text null, "approved_at" timestamptz null, "retired_by" text null, "retired_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "knowledge_item_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_knowledge_item_deleted_at" ON "knowledge_item" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_knowledge_item_key_language_status" ON "knowledge_item" ("key", "language", "status") WHERE deleted_at IS NULL;`
    )
    // Hand-written (commerce-operations.md 5.3): unique (key, store_id, market,
    // language, version) with NULL store or market compared as equal.
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_knowledge_item_version_unique" ON "knowledge_item" ("key", coalesce("store_id", ''), coalesce("market", ''), "language", "version") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "support_case" ("id" text not null, "store_id" text not null, "market" text null, "language" text check ("language" in ('nl', 'de', 'en')) not null, "channel" text check ("channel" in ('email', 'contact_form', 'chat', 'other')) not null, "category" text check ("category" in ('order_status', 'shipping', 'delivery_delay', 'product_info', 'availability', 'cancellation', 'return', 'refund', 'damaged', 'wrong_item', 'payment', 'complaint', 'privacy_request', 'fraud_concern', 'other')) null, "priority" text check ("priority" in ('low', 'normal', 'high', 'urgent')) not null default 'normal', "status" text check ("status" in ('new', 'open', 'waiting_customer', 'waiting_internal', 'escalated', 'resolved', 'closed')) not null default 'new', "order_id" text null, "identity_state" text check ("identity_state" in ('none', 'verified_order_token', 'failed')) not null default 'none', "identity_failures" integer not null default 0, "signals" jsonb null, "confidence" text null, "classifier_version" text null, "escalation_reasons" jsonb null, "assigned_to" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "support_case_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_support_case_deleted_at" ON "support_case" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_support_case_store_id_status_created_at" ON "support_case" ("store_id", "status", "created_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "support_case_event" ("id" text not null, "case_id" text not null, "store_id" text not null, "type" text not null, "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) not null, "actor_id" text not null, "data" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "support_case_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_support_case_event_deleted_at" ON "support_case_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_support_case_event_case_id_created_at" ON "support_case_event" ("case_id", "created_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "support_message" ("id" text not null, "case_id" text not null, "store_id" text not null, "direction" text check ("direction" in ('inbound', 'outbound_draft', 'outbound_approved', 'internal_note')) not null, "body" text not null, "language" text check ("language" in ('nl', 'de', 'en')) not null, "created_by" text not null, "template_id" text null, "evidence_refs" jsonb null, "tools_used" jsonb null, "approved_by" text null, "approved_at" timestamptz null, "rejected_by" text null, "rejected_at" timestamptz null, "reject_reason" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "support_message_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_support_message_deleted_at" ON "support_message" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_support_message_case_id_created_at" ON "support_message" ("case_id", "created_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "knowledge_item" cascade;`)

    this.addSql(`drop table if exists "support_case" cascade;`)

    this.addSql(`drop table if exists "support_case_event" cascade;`)

    this.addSql(`drop table if exists "support_message" cascade;`)
  }
}
