import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261201135912 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "approval" ("id" text not null, "subject_type" text check ("subject_type" in ('launch', 'publication', 'price', 'campaign', 'policy')) not null, "subject_id" text not null, "store_id" text null, "validation_run_id" text null, "requested_by" jsonb not null, "requested_at" timestamptz not null, "expires_at" timestamptz not null, "decision" text check ("decision" in ('pending', 'approved', 'rejected', 'expired')) not null default 'pending', "decided_by" text null, "decided_at" timestamptz null, "note" text null, "evidence_snapshot_hash" text not null, "consumed_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "approval_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_approval_deleted_at" ON "approval" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_approval_subject_type_subject_id" ON "approval" ("subject_type", "subject_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_approval_decision" ON "approval" ("decision") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "lifecycle_event" ("id" text not null, "link_id" text not null, "product_id" text null, "store_id" text null, "from" integer null, "to" integer not null, "at" timestamptz not null, "actor_type" text check ("actor_type" in ('system', 'admin', 'agent')) not null, "actor_id" text not null, "evidence_ref" text not null, "rule_version" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "lifecycle_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_lifecycle_event_deleted_at" ON "lifecycle_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_lifecycle_event_link_id_at" ON "lifecycle_event" ("link_id", "at") WHERE deleted_at IS NULL;`
    )

    // Defence in depth (product-lifecycle.md 2 and 4): states are 1..8, and a
    // decided approval always names the deciding admin user.
    this.addSql(
      `alter table if exists "lifecycle_event" add constraint "lifecycle_event_state_range" check ("to" between 1 and 8 and ("from" is null or "from" between 1 and 8));`
    )
    this.addSql(
      `alter table if exists "approval" add constraint "approval_decided_by_user" check ("decision" not in ('approved', 'rejected') or ("decided_by" is not null and "decided_at" is not null));`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "approval" cascade;`)

    this.addSql(`drop table if exists "lifecycle_event" cascade;`)
  }
}
