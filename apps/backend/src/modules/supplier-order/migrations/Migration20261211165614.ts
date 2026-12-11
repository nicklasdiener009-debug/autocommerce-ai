import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211165614 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "supplier_order_submission" drop constraint if exists "supplier_order_submission_supplier_order_id_attempt_unique";`
    )
    this.addSql(
      `alter table if exists "supplier_order_submission" drop constraint if exists "supplier_order_submission_supplier_order_id_unique";`
    )
    this.addSql(
      `alter table if exists "supplier_order_item" drop constraint if exists "supplier_order_item_supplier_order_id_order_line_id_unique";`
    )
    this.addSql(
      `alter table if exists "supplier_order_authorization" drop constraint if exists "supplier_order_authorization_submission_id_unique";`
    )
    this.addSql(
      `alter table if exists "supplier_order" drop constraint if exists "supplier_order_order_id_supplier_id_generation_unique";`
    )
    this.addSql(
      `alter table if exists "supplier_order" drop constraint if exists "supplier_order_idempotency_key_unique";`
    )
    this.addSql(
      `alter table if exists "shipment_status_event" drop constraint if exists "shipment_status_event_shipment_id_status_source_observed_at_unique";`
    )
    this.addSql(
      `alter table if exists "shipment_item" drop constraint if exists "shipment_item_shipment_id_supplier_order_item_id_unique";`
    )
    this.addSql(
      `alter table if exists "shipment" drop constraint if exists "shipment_supplier_order_id_external_shipment_ref_unique";`
    )
    this.addSql(
      `create table if not exists "shipment" ("id" text not null, "supplier_order_id" text not null, "order_id" text not null, "store_id" text not null, "connector_kind" text check ("connector_kind" in ('live', 'simulation')) not null, "external_shipment_ref" text null, "carrier_code" text null, "tracking_number" text null, "tracking_url" text null, "tracking_url_rejected" text null, "status" text check ("status" in ('pending', 'in_transit', 'out_for_delivery', 'delivered', 'exception', 'lost', 'returned_to_sender')) not null default 'pending', "source" text check ("source" in ('supplier', 'carrier', 'admin')) not null, "estimated_delivery" timestamptz null, "estimated_delivery_source" text null, "delivered_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "shipment_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_shipment_deleted_at" ON "shipment" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_shipment_supplier_order_id_external_shipment_ref_unique" ON "shipment" ("supplier_order_id", "external_shipment_ref") WHERE external_shipment_ref IS NOT NULL AND deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_shipment_order_id" ON "shipment" ("order_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_shipment_store_id" ON "shipment" ("store_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "shipment_item" ("id" text not null, "shipment_id" text not null, "supplier_order_item_id" text not null, "quantity" integer not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "shipment_item_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_shipment_item_deleted_at" ON "shipment_item" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_shipment_item_shipment_id_supplier_order_item_id_unique" ON "shipment_item" ("shipment_id", "supplier_order_item_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_shipment_item_supplier_order_item_id" ON "shipment_item" ("supplier_order_item_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "shipment_status_event" ("id" text not null, "shipment_id" text not null, "status" text check ("status" in ('pending', 'in_transit', 'out_for_delivery', 'delivered', 'exception', 'lost', 'returned_to_sender')) not null, "source" text check ("source" in ('supplier', 'carrier', 'admin')) not null, "observed_at" timestamptz not null, "raw_code" text null, "applied" boolean not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "shipment_status_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_shipment_status_event_deleted_at" ON "shipment_status_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_shipment_status_event_shipment_id_status_source_observed_at_unique" ON "shipment_status_event" ("shipment_id", "status", "source", "observed_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_order" ("id" text not null, "order_id" text not null, "store_id" text not null, "supplier_id" text not null, "generation" integer not null default 1, "connector_id" text not null, "connector_kind" text check ("connector_kind" in ('live', 'simulation')) not null, "status" text check ("status" in ('draft', 'awaiting_approval', 'submission_pending', 'blocked_by_policy', 'submission_uncertain', 'accepted', 'rejected', 'processing', 'partially_shipped', 'shipped', 'delivered', 'cancellation_requested', 'manual_intervention', 'cancelled')) not null default 'draft', "idempotency_key" text not null, "external_order_ref" text null, "currency" text not null, "destination_country" text not null, "expected_cost_minor" integer not null, "confirmed_cost_minor" integer null, "next_attempt_at" timestamptz null, "pending_exception" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_order_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_order_deleted_at" ON "supplier_order" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_order_idempotency_key_unique" ON "supplier_order" ("idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_order_order_id_supplier_id_generation_unique" ON "supplier_order" ("order_id", "supplier_id", "generation") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_order_store_id_status" ON "supplier_order" ("store_id", "status") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_order_order_id" ON "supplier_order" ("order_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_order_authorization" ("id" text not null, "supplier_order_id" text not null, "submission_id" text not null, "governance_key" text not null, "decision" text check ("decision" in ('allow', 'require_approval', 'deny')) not null, "policy_version" text not null, "reasons" jsonb not null, "approval_request_id" text null, "at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_order_authorization_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_order_authorization_deleted_at" ON "supplier_order_authorization" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_order_authorization_supplier_order_id" ON "supplier_order_authorization" ("supplier_order_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_order_authorization_submission_id_unique" ON "supplier_order_authorization" ("submission_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_order_item" ("id" text not null, "supplier_order_id" text not null, "order_line_id" text not null, "variant_id" text not null, "supplier_variant_ref" text not null, "quantity" integer not null, "expected_cost_minor" integer not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_order_item_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_order_item_deleted_at" ON "supplier_order_item" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_order_item_supplier_order_id_order_line_id_unique" ON "supplier_order_item" ("supplier_order_id", "order_line_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_order_submission" ("id" text not null, "supplier_order_id" text not null, "attempt" integer not null, "state" text check ("state" in ('claimed', 'sent', 'accepted', 'rejected', 'uncertain', 'not_sent')) not null, "claimed_by" text not null, "claimed_at" timestamptz not null, "lease_until" timestamptz not null, "request_hash" text not null, "governance_key" text not null, "sent_at" timestamptz null, "outcome_code" text null, "finished_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_order_submission_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_order_submission_deleted_at" ON "supplier_order_submission" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_order_submission_supplier_order_id_unique" ON "supplier_order_submission" ("supplier_order_id") WHERE state IN ('claimed', 'sent') AND deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_order_submission_supplier_order_id_attempt_unique" ON "supplier_order_submission" ("supplier_order_id", "attempt") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_order_submission_state_lease_until" ON "supplier_order_submission" ("state", "lease_until") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_order_transition" ("id" text not null, "supplier_order_id" text not null, "from_status" text null, "to_status" text not null, "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) not null, "actor_id" text not null, "reason_code" text not null, "evidence_ref" text null, "at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_order_transition_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_order_transition_deleted_at" ON "supplier_order_transition" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_order_transition_supplier_order_id_at" ON "supplier_order_transition" ("supplier_order_id", "at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "shipment" cascade;`)

    this.addSql(`drop table if exists "shipment_item" cascade;`)

    this.addSql(`drop table if exists "shipment_status_event" cascade;`)

    this.addSql(`drop table if exists "supplier_order" cascade;`)

    this.addSql(`drop table if exists "supplier_order_authorization" cascade;`)

    this.addSql(`drop table if exists "supplier_order_item" cascade;`)

    this.addSql(`drop table if exists "supplier_order_submission" cascade;`)

    this.addSql(`drop table if exists "supplier_order_transition" cascade;`)
  }
}
