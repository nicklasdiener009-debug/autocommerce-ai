import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261219043000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "stripe_dead_letter" ("id" text not null, "event_type" text not null, "reason" text not null, "related_ref" text null, "raw_body" text not null, "status" text not null default 'pending', "attempts" integer not null default 0, "last_error" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "stripe_dead_letter_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_stripe_dead_letter_deleted_at" ON "stripe_dead_letter" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_stripe_dead_letter_status_related_ref" ON "stripe_dead_letter" ("status", "related_ref") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "stripe_dead_letter" cascade;`)
  }
}
