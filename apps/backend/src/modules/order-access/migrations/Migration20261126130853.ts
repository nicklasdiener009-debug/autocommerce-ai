import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261126130853 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "order_access" drop constraint if exists "order_access_order_ref_unique";`
    )
    this.addSql(
      `alter table if exists "order_access" drop constraint if exists "order_access_cart_id_unique";`
    )
    this.addSql(
      `create table if not exists "order_access" ("id" text not null, "cart_id" text not null, "order_ref" text not null, "token_hash" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "order_access_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_order_access_deleted_at" ON "order_access" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_order_access_cart_id_unique" ON "order_access" ("cart_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_order_access_order_ref_unique" ON "order_access" ("order_ref") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "processed_stripe_event" ("id" text not null, "event_type" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "processed_stripe_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_processed_stripe_event_deleted_at" ON "processed_stripe_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "order_access" cascade;`)

    this.addSql(`drop table if exists "processed_stripe_event" cascade;`)
  }
}
