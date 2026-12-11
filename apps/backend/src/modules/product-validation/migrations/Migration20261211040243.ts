import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211040243 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "validation_result" drop constraint if exists "validation_result_run_id_check_id_unique";`
    )
    this.addSql(
      `create table if not exists "validation_attestation" ("id" text not null, "link_id" text not null, "kind" text check ("kind" in ('safety', 'legal', 'ip', 'claims')) not null, "decision" text check ("decision" in ('confirmed', 'rejected')) not null, "reason_code" text not null, "catalogue_hash" text not null, "decided_by" text not null, "decided_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "validation_attestation_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_validation_attestation_deleted_at" ON "validation_attestation" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_validation_attestation_link_id_kind_decided_at" ON "validation_attestation" ("link_id", "kind", "decided_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "validation_cost_input" ("id" text not null, "link_id" text null, "market" text check ("market" in ('nl', 'de')) not null, "kind" text check ("kind" in ('shipping_cost_minor', 'payment_fee_bp', 'payment_fee_fixed_minor')) not null, "value" text not null, "entered_by" text not null, "entered_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "validation_cost_input_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_validation_cost_input_deleted_at" ON "validation_cost_input" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_validation_cost_input_link_id_market_kind_entered_at" ON "validation_cost_input" ("link_id", "market", "kind", "entered_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "validation_result" ("id" text not null, "run_id" text not null, "check_id" text not null, "stage" integer not null, "mandatory" boolean not null, "status" text check ("status" in ('passed', 'passed_with_warnings', 'failed', 'blocked', 'requires_owner_approval')) not null, "evidence" text check ("evidence" in ('verified', 'supplier_reported', 'estimated', 'assumed', 'unknown', 'ai_suggested')) not null, "details" jsonb not null, "message" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "validation_result_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_validation_result_deleted_at" ON "validation_result" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_validation_result_run_id_check_id_unique" ON "validation_result" ("run_id", "check_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "validation_run" ("id" text not null, "link_id" text not null, "product_id" text not null, "store_id" text null, "rule_version" text not null, "status" text check ("status" in ('pending', 'passed', 'passed_with_warnings', 'failed', 'blocked', 'requires_owner_approval')) not null default 'pending', "started_at" timestamptz not null, "finished_at" timestamptz null, "input_hash" text null, "dependencies" jsonb null, "expired_at" timestamptz null, "expired_reason" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "validation_run_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_validation_run_deleted_at" ON "validation_run" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_validation_run_link_id_finished_at" ON "validation_run" ("link_id", "finished_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "validation_attestation" cascade;`)

    this.addSql(`drop table if exists "validation_cost_input" cascade;`)

    this.addSql(`drop table if exists "validation_result" cascade;`)

    this.addSql(`drop table if exists "validation_run" cascade;`)
  }
}
