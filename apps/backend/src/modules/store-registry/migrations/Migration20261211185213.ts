import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211185213 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "store_registry_entry" drop constraint if exists "store_registry_entry_sales_channel_id_unique";`
    )
    this.addSql(
      `alter table if exists "store_registry_entry" drop constraint if exists "store_registry_entry_store_id_unique";`
    )
    this.addSql(
      `create table if not exists "localisation_status" ("id" text not null, "store_id" text not null, "product_id" text not null, "locale" text not null, "status" text check ("status" in ('missing', 'machine_draft', 'reviewed')) not null, "content_hash" text null, "updated_by_type" text check ("updated_by_type" in ('admin', 'system', 'agent')) not null, "updated_by_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "localisation_status_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_localisation_status_deleted_at" ON "localisation_status" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_localisation_status_store_product_locale" ON "localisation_status" ("store_id", "product_id", "locale") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_localisation_status_store_id_status" ON "localisation_status" ("store_id", "status") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "store_registry_entry" ("id" text not null, "store_id" text not null, "sales_channel_id" text not null, "brand" text not null, "niche" text not null, "status" text check ("status" in ('draft', 'staging', 'active', 'paused', 'archived')) not null default 'draft', "markets" jsonb not null, "languages" jsonb not null, "currencies" jsonb not null, "policy_refs" jsonb not null, "automation_policy_refs" jsonb not null, "storefront_config" jsonb not null, "supplier_rules" jsonb not null, "spec_key" text not null, "version" integer not null default 1, "status_changed_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "store_registry_entry_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_store_registry_entry_store_id_unique" ON "store_registry_entry" ("store_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_store_registry_entry_sales_channel_id_unique" ON "store_registry_entry" ("sales_channel_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_store_registry_entry_deleted_at" ON "store_registry_entry" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_store_registry_entry_status" ON "store_registry_entry" ("status") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "store_registry_event" ("id" text not null, "store_id" text not null, "kind" text check ("kind" in ('created', 'status_changed', 'config_changed', 'supplier_rules_changed', 'activation_failed')) not null, "from_status" text null, "to_status" text null, "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) not null, "actor_id" text not null, "policy_version" text null, "approval_id" text null, "reservation_id" text null, "idempotency_key" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "store_registry_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_store_registry_event_deleted_at" ON "store_registry_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_store_registry_event_store_id_created_at" ON "store_registry_event" ("store_id", "created_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_store_registry_event_idempotency" ON "store_registry_event" ("idempotency_key") WHERE idempotency_key IS NOT NULL AND deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "localisation_status" cascade;`)

    this.addSql(`drop table if exists "store_registry_entry" cascade;`)

    this.addSql(`drop table if exists "store_registry_event" cascade;`)
  }
}
