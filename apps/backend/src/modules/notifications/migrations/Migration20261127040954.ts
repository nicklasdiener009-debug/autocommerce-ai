import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261127040954 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "ac_notification_dispatch" drop constraint if exists "ac_notification_dispatch_subject_id_template_unique";`
    )
    this.addSql(
      `create table if not exists "ac_notification_dispatch" ("id" text not null, "template" text not null, "subject_id" text not null, "status" text check ("status" in ('pending', 'sending', 'retry', 'sent', 'failed', 'skipped')) not null default 'pending', "attempts" integer not null default 0, "next_attempt_at" timestamptz null, "locked_until" timestamptz null, "last_error" text null, "external_id" text null, "sent_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ac_notification_dispatch_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ac_notification_dispatch_deleted_at" ON "ac_notification_dispatch" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_ac_notification_dispatch_subject_id_template_unique" ON "ac_notification_dispatch" ("subject_id", "template") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_ac_notification_dispatch_status_next_attempt_at" ON "ac_notification_dispatch" ("status", "next_attempt_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "ac_notification_dispatch" cascade;`)
  }
}
