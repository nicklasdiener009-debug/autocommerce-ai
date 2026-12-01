import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261128003823 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "supplier_sync_checkpoint" drop constraint if exists "supplier_sync_checkpoint_supplier_id_domain_unique";`
    )
    this.addSql(
      `alter table if exists "product_quality_score" drop constraint if exists "product_quality_score_link_id_unique";`
    )
    this.addSql(
      `create table if not exists "product_quality_score" ("id" text not null, "link_id" text not null, "supplier_id" text not null, "product_id" text null, "score" integer null, "rules_version" text not null, "components" jsonb not null, "computed_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "product_quality_score_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_product_quality_score_deleted_at" ON "product_quality_score" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_product_quality_score_link_id_unique" ON "product_quality_score" ("link_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_product_quality_score_supplier_id_score" ON "product_quality_score" ("supplier_id", "score") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_sync_checkpoint" ("id" text not null, "supplier_id" text not null, "domain" text check ("domain" in ('catalogue', 'stock', 'cost')) not null, "cursor" text null, "since" text null, "sequence" text null, "run_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_sync_checkpoint_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_sync_checkpoint_deleted_at" ON "supplier_sync_checkpoint" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_sync_checkpoint_supplier_id_domain_unique" ON "supplier_sync_checkpoint" ("supplier_id", "domain") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_sync_event" ("id" text not null, "supplier_id" text not null, "run_id" text not null, "domain" text check ("domain" in ('catalogue', 'stock', 'cost')) not null, "type" text check ("type" in ('run_succeeded', 'run_partial', 'run_failed', 'auth_failed', 'rate_limited', 'timeout', 'unavailable', 'invalid_response', 'stale_feed')) not null, "code" text null, "occurred_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_sync_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_sync_event_deleted_at" ON "supplier_sync_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_sync_event_supplier_id_occurred_at" ON "supplier_sync_event" ("supplier_id", "occurred_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_sync_run" ("id" text not null, "supplier_id" text not null, "domain" text check ("domain" in ('catalogue', 'stock', 'cost')) not null, "kind" text check ("kind" in ('full_import', 'incremental', 'stock_only', 'price_only', 'validation_only', 'recovery')) not null, "effective_kind" text not null, "trigger" text check ("trigger" in ('manual', 'scheduled')) not null, "status" text check ("status" in ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled')) not null, "started_at" timestamptz not null, "finished_at" timestamptz null, "attempt" integer not null default 1, "recovers_run_id" text null, "checkpoint_in" jsonb null, "checkpoint_out" jsonb null, "counts" jsonb not null, "error_summary" jsonb not null, "source_meta" jsonb not null, "catalogue_import_run_id" text null, "quarantine" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_sync_run_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_sync_run_deleted_at" ON "supplier_sync_run" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_sync_run_supplier_id_domain_started_at" ON "supplier_sync_run" ("supplier_id", "domain", "started_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_sync_run_status" ON "supplier_sync_run" ("status") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "product_quality_score" cascade;`)

    this.addSql(`drop table if exists "supplier_sync_checkpoint" cascade;`)

    this.addSql(`drop table if exists "supplier_sync_event" cascade;`)

    this.addSql(`drop table if exists "supplier_sync_run" cascade;`)
  }
}
