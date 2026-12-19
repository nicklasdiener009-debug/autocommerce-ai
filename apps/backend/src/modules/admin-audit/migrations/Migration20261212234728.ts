import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212234728 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "admin_audit" ("id" text not null, "actor_type" text not null, "actor_id" text not null, "method" text not null, "route" text not null, "path_ids" text not null, "store_id" text null, "status" integer not null, "occurred_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "admin_audit_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_admin_audit_deleted_at" ON "admin_audit" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_admin_audit_occurred_at" ON "admin_audit" ("occurred_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_admin_audit_actor_id_occurred_at" ON "admin_audit" ("actor_id", "occurred_at") WHERE deleted_at IS NULL;`
    )
    // Insert only at the database level too: any UPDATE, DELETE or TRUNCATE raises.
    this.addSql(
      `create or replace function "admin_audit_insert_only"() returns trigger language plpgsql as $$ begin raise exception 'admin_audit_insert_only: % on % is not allowed', TG_OP, TG_TABLE_NAME; end $$;`
    )
    this.addSql(
      `drop trigger if exists "admin_audit_insert_only" on "admin_audit";`
    )
    this.addSql(
      `create trigger "admin_audit_insert_only" before update or delete on "admin_audit" for each row execute function "admin_audit_insert_only"();`
    )
    this.addSql(
      `drop trigger if exists "admin_audit_no_truncate" on "admin_audit";`
    )
    this.addSql(
      `create trigger "admin_audit_no_truncate" before truncate on "admin_audit" for each statement execute function "admin_audit_insert_only"();`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "admin_audit" cascade;`)
    this.addSql(`drop function if exists "admin_audit_insert_only"();`)
  }
}
