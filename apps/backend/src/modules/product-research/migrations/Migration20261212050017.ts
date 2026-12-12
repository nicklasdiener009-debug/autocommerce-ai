import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** RS-L3 (actor columns) and RS-L5 (run lock table). All additions are nullable or new. */
export class Migration20261212050017 extends Migration {
  override async up(): Promise<void> {
    for (const t of [
      "research_candidate",
      "research_report",
      "research_score",
    ]) {
      this.addSql(
        `alter table if exists "${t}" add column if not exists "actor_type" text null, add column if not exists "actor_id" text null;`
      )
    }
    this.addSql(
      `create table if not exists "research_run_lock" ("id" text not null, "lock_key" text not null, "holder" text not null, "expires_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "research_run_lock_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_research_run_lock_deleted_at" ON "research_run_lock" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_research_run_lock_lock_key_unique" ON "research_run_lock" ("lock_key") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "research_run_lock" cascade;`)
    for (const t of [
      "research_candidate",
      "research_report",
      "research_score",
    ]) {
      this.addSql(
        `alter table if exists "${t}" drop column if exists "actor_type", drop column if exists "actor_id";`
      )
    }
  }
}
