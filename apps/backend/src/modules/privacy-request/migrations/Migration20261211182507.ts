import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211182507 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "intake_contact" drop constraint if exists "intake_contact_case_id_unique";`
    )
    this.addSql(
      `create table if not exists "intake_contact" ("id" text not null, "store_id" text not null, "case_id" text not null, "email" text null, "email_hash" text null, "language" text check ("language" in ('nl', 'de', 'en')) not null, "ack_status" text check ("ack_status" in ('pending', 'sent', 'not_sent')) not null default 'pending', "ack_reason" text null, "erased_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "intake_contact_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_intake_contact_deleted_at" ON "intake_contact" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_intake_contact_store_id_email_hash" ON "intake_contact" ("store_id", "email_hash") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_intake_contact_case_id_unique" ON "intake_contact" ("case_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "privacy_request" ("id" text not null, "store_id" text not null, "kind" text check ("kind" in ('access', 'deletion', 'correction')) not null, "status" text check ("status" in ('received', 'verified', 'in_progress', 'completed', 'rejected')) not null default 'received', "contact_id" text not null, "case_id" text null, "language" text check ("language" in ('nl', 'de', 'en')) not null, "details" text null, "identity_state" text check ("identity_state" in ('none', 'verified_order_token', 'failed')) not null default 'none', "verification_failures" integer not null default 0, "order_id" text null, "received_at" timestamptz not null, "due_at" timestamptz not null, "export_generated_at" timestamptz null, "resolution" text check ("resolution" in ('export_provided', 'contact_data_erased', 'corrected', 'nothing_to_correct')) null, "reject_reason" text check ("reject_reason" in ('identity_not_verified', 'duplicate', 'not_applicable', 'withdrawn')) null, "retention_note" text null, "decided_by" text null, "decided_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "privacy_request_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_privacy_request_deleted_at" ON "privacy_request" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_privacy_request_store_id_status_due_at" ON "privacy_request" ("store_id", "status", "due_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_privacy_request_contact_id" ON "privacy_request" ("contact_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "privacy_request_event" ("id" text not null, "request_id" text not null, "store_id" text not null, "type" text not null, "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) not null, "actor_id" text not null, "data" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "privacy_request_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_privacy_request_event_deleted_at" ON "privacy_request_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_privacy_request_event_request_id_created_at" ON "privacy_request_event" ("request_id", "created_at") WHERE deleted_at IS NULL;`
    )

    // Append-only history: the database refuses UPDATE, DELETE and TRUNCATE on events.
    this.addSql(
      `create or replace function "privacy_request_event_append_only"() returns trigger language plpgsql as $$ begin raise exception 'privacy_request_event is append-only'; end; $$;`
    )
    this.addSql(
      `drop trigger if exists "privacy_request_event_no_change" on "privacy_request_event";`
    )
    this.addSql(
      `create trigger "privacy_request_event_no_change" before update or delete on "privacy_request_event" for each row execute function "privacy_request_event_append_only"();`
    )
    this.addSql(
      `drop trigger if exists "privacy_request_event_no_truncate" on "privacy_request_event";`
    )
    this.addSql(
      `create trigger "privacy_request_event_no_truncate" before truncate on "privacy_request_event" for each statement execute function "privacy_request_event_append_only"();`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "intake_contact" cascade;`)

    this.addSql(`drop table if exists "privacy_request" cascade;`)

    this.addSql(`drop table if exists "privacy_request_event" cascade;`)
    this.addSql(
      `drop function if exists "privacy_request_event_append_only"();`
    )
  }
}
