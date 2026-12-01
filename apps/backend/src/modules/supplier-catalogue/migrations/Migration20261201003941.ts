import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261201003941 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "supplier_variant_link" drop constraint if exists "supplier_variant_link_supplier_id_external_variant_id_unique";`
    )
    this.addSql(
      `alter table if exists "supplier_product_link" drop constraint if exists "supplier_product_link_supplier_id_external_product_id_unique";`
    )
    this.addSql(
      `alter table if exists "supplier_match_candidate" drop constraint if exists "supplier_match_candidate_kind_link_a_id_link_b_id_match_key_unique";`
    )
    this.addSql(
      `create table if not exists "supplier_match_candidate" ("id" text not null, "kind" text check ("kind" in ('same_gtin', 'same_brand_mpn')) not null, "link_a_id" text not null, "link_b_id" text not null, "supplier_a_id" text not null, "supplier_b_id" text not null, "match_key" text not null, "status" text check ("status" in ('proposed', 'confirmed_same', 'different', 'ignored')) not null default 'proposed', "decided_at" timestamptz null, "decided_by" text null, "note" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_match_candidate_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_match_candidate_deleted_at" ON "supplier_match_candidate" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_match_candidate_kind_link_a_id_link_b_id_match_key_unique" ON "supplier_match_candidate" ("kind", "link_a_id", "link_b_id", "match_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_match_candidate_status" ON "supplier_match_candidate" ("status") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_product_link" ("id" text not null, "supplier_id" text not null, "external_product_id" text not null, "product_id" text null, "variants" jsonb not null, "content_hash" text null, "provenance" jsonb not null, "data" jsonb not null, "last_run_id" text not null, "last_catalogue_import_run_id" text null, "last_result" text not null, "last_seen_at" timestamptz not null, "source_updated_at" timestamptz null, "quarantine" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_product_link_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_product_link_deleted_at" ON "supplier_product_link" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_product_link_supplier_id_external_product_id_unique" ON "supplier_product_link" ("supplier_id", "external_product_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_product_link_product_id" ON "supplier_product_link" ("product_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "supplier_variant_link" ("id" text not null, "supplier_id" text not null, "external_variant_id" text not null, "link_id" text not null, "external_product_id" text not null, "product_id" text null, "variant_id" text null, "sku" text null, "gtin14" text null, "brand_mpn" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "supplier_variant_link_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_variant_link_deleted_at" ON "supplier_variant_link" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_supplier_variant_link_supplier_id_external_variant_id_unique" ON "supplier_variant_link" ("supplier_id", "external_variant_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_variant_link_link_id" ON "supplier_variant_link" ("link_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_variant_link_gtin14" ON "supplier_variant_link" ("gtin14") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_supplier_variant_link_brand_mpn" ON "supplier_variant_link" ("brand_mpn") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "supplier_match_candidate" cascade;`)

    this.addSql(`drop table if exists "supplier_product_link" cascade;`)

    this.addSql(`drop table if exists "supplier_variant_link" cascade;`)
  }
}
