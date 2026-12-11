import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211155356 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "store_profile" drop constraint if exists "store_profile_price_list_id_unique";`
    )
    this.addSql(
      `alter table if exists "store_profile" drop constraint if exists "store_profile_publishable_key_id_unique";`
    )
    this.addSql(
      `alter table if exists "store_profile" drop constraint if exists "store_profile_sales_channel_id_unique";`
    )
    this.addSql(
      `alter table if exists "publication_event" drop constraint if exists "publication_event_approval_id_unique";`
    )
    this.addSql(
      `create table if not exists "launch_package" ("id" text not null, "link_id" text not null, "product_id" text not null, "store_id" text not null, "validation_run_id" text not null, "prices" jsonb not null, "catalogue_hash" text not null, "readiness" jsonb not null, "evidence_hash" text not null, "created_by" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "launch_package_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_launch_package_deleted_at" ON "launch_package" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_launch_package_link_id_store_id" ON "launch_package" ("link_id", "store_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "publication_event" ("id" text not null, "link_id" text not null, "product_id" text not null, "store_id" text not null, "kind" text check ("kind" in ('publish', 'unpublish', 'rollback')) not null, "approval_id" text null, "status" text check ("status" in ('pending', 'applied', 'failed')) not null default 'pending', "before" jsonb not null, "intended" jsonb not null, "after" jsonb null, "actor_type" text check ("actor_type" in ('admin', 'system')) not null, "actor_id" text not null, "finished_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "publication_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_publication_event_deleted_at" ON "publication_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_publication_event_product_id_store_id" ON "publication_event" ("product_id", "store_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_publication_event_status" ON "publication_event" ("status") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_publication_event_approval_id_unique" ON "publication_event" ("approval_id") WHERE approval_id IS NOT NULL AND deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "store_profile" ("id" text not null, "sales_channel_id" text not null, "publishable_key_id" text not null, "price_list_id" text not null, "market" text check ("market" in ('nl', 'de')) not null, "currency" text check ("currency" in ('eur')) not null default 'eur', "locales" jsonb not null, "storefront_url" text not null, "publication_enabled" boolean not null default false, "restart_required" boolean not null default true, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "store_profile_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_store_profile_sales_channel_id_unique" ON "store_profile" ("sales_channel_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_store_profile_publishable_key_id_unique" ON "store_profile" ("publishable_key_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_store_profile_price_list_id_unique" ON "store_profile" ("price_list_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_store_profile_deleted_at" ON "store_profile" ("deleted_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "launch_package" cascade;`)

    this.addSql(`drop table if exists "publication_event" cascade;`)

    this.addSql(`drop table if exists "store_profile" cascade;`)
  }
}
