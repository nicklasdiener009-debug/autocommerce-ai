import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261201140246 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "research_candidate" drop constraint if exists "research_candidate_link_id_unique";`
    )
    this.addSql(
      `create table if not exists "research_assumption" ("id" text not null, "candidate_id" text not null, "key" text not null, "value" text not null, "unit" text null, "entered_by" text not null, "entered_at" timestamptz not null, "note" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "research_assumption_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_research_assumption_deleted_at" ON "research_assumption" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_research_assumption_candidate_id_key" ON "research_assumption" ("candidate_id", "key") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "research_candidate" ("id" text not null, "link_id" text not null, "product_id" text not null, "supplier_id" text not null, "status" text check ("status" in ('candidate', 'evaluated', 'disqualified', 'archived')) not null default 'candidate', "duplicate_of" text null, "created_from_run_id" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "research_candidate_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_research_candidate_deleted_at" ON "research_candidate" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_research_candidate_link_id_unique" ON "research_candidate" ("link_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_research_candidate_status" ON "research_candidate" ("status") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_research_candidate_supplier_id" ON "research_candidate" ("supplier_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "research_report" ("id" text not null, "scoring_version" text not null, "generated_at" timestamptz not null, "candidate_ids" jsonb not null, "body_json" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "research_report_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_research_report_deleted_at" ON "research_report" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_research_report_generated_at" ON "research_report" ("generated_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "research_score" ("id" text not null, "candidate_id" text not null, "scoring_version" text not null, "inputs" jsonb not null, "weights" jsonb not null, "components" jsonb not null, "total" integer not null, "confidence" text check ("confidence" in ('high', 'medium', 'low')) not null, "missing" jsonb not null, "disqualifiers" jsonb not null, "reasons" jsonb not null, "computed_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "research_score_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_research_score_deleted_at" ON "research_score" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_research_score_candidate_id_computed_at" ON "research_score" ("candidate_id", "computed_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "research_assumption" cascade;`)

    this.addSql(`drop table if exists "research_candidate" cascade;`)

    this.addSql(`drop table if exists "research_report" cascade;`)

    this.addSql(`drop table if exists "research_score" cascade;`)
  }
}
