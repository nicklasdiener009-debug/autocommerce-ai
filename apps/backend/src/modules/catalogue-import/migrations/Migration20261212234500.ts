import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** B127-07: old product handle -> product, for permanent redirects. */
export class Migration20261212234500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "product_handle_redirect" ("id" text not null, "old_handle" text not null, "new_handle" text not null, "product_id" text not null, "serve" boolean not null default false, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "product_handle_redirect_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_product_handle_redirect_deleted_at" ON "product_handle_redirect" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_product_handle_redirect_old_handle_unique" ON "product_handle_redirect" ("old_handle") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_product_handle_redirect_product_id" ON "product_handle_redirect" ("product_id") WHERE deleted_at IS NULL;`
    )
  }

  // Run `catalogue:handles -- down` first: dropping the table discards the
  // old handles of migrated products (IR-W2-122 L4).
  override async down(): Promise<void> {
    this.addSql(`drop table if exists "product_handle_redirect" cascade;`)
  }
}
