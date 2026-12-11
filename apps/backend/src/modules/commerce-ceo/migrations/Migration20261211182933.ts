import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211182933 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "operating_cycle" drop constraint if exists "operating_cycle_store_id_unique";`
    )
    this.addSql(
      `alter table if exists "operating_cycle" drop constraint if exists "operating_cycle_store_id_idempotency_key_unique";`
    )
    this.addSql(
      `alter table if exists "learning_record" drop constraint if exists "learning_record_decision_id_unique";`
    )
    this.addSql(
      `alter table if exists "business_report" drop constraint if exists "business_report_store_id_idempotency_key_unique";`
    )
    this.addSql(
      `alter table if exists "business_objective" drop constraint if exists "business_objective_store_id_key_unique";`
    )
    this.addSql(
      `alter table if exists "business_objective" drop constraint if exists "business_objective_store_id_key_version_unique";`
    )
    this.addSql(
      `alter table if exists "business_decision" drop constraint if exists "business_decision_idempotency_key_unique";`
    )
    this.addSql(
      `create table if not exists "business_decision" ("id" text not null, "store_id" text not null, "cycle_id" text null, "agent_id" text not null, "idempotency_key" text not null, "trigger" text not null, "objective_version" text not null, "evidence" jsonb not null, "alternatives" jsonb not null, "recommendation" jsonb not null, "expected_impact" jsonb not null, "risk" text check ("risk" in ('low', 'medium', 'high')) not null, "confidence_bp" integer not null, "financial_impact_minor" numeric null, "financial_impact_label" text check ("financial_impact_label" in ('actual', 'estimated', 'pending', 'incomplete', 'simulated', 'unknown')) not null, "rules_version" text not null, "policy_version" text null, "approval_id" text null, "execution_status" text check ("execution_status" in ('recorded', 'awaiting_approval', 'approved', 'rejected', 'expired', 'cancelled', 'blocked')) not null, "outcome" jsonb null, "outcome_evaluated_at" timestamptz null, "raw_financial_impact_minor" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "business_decision_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_business_decision_deleted_at" ON "business_decision" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_business_decision_idempotency_key_unique" ON "business_decision" ("idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_business_decision_store_id_created_at" ON "business_decision" ("store_id", "created_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_business_decision_store_id_agent_id_trigger" ON "business_decision" ("store_id", "agent_id", "trigger") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "business_objective" ("id" text not null, "store_id" text not null, "key" text not null, "version" integer not null, "targets" jsonb not null, "status" text check ("status" in ('active', 'superseded')) not null default 'active', "note_code" text null, "set_by" text not null, "set_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "business_objective_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_business_objective_deleted_at" ON "business_objective" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_business_objective_store_id_key_version_unique" ON "business_objective" ("store_id", "key", "version") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_business_objective_store_id_key_unique" ON "business_objective" ("store_id", "key") WHERE status = 'active' AND deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "business_report" ("id" text not null, "store_id" text not null, "kind" text check ("kind" in ('daily', 'weekly')) not null, "period_start" timestamptz not null, "period_end" timestamptz not null, "idempotency_key" text not null, "body" jsonb not null, "generated_by_type" text not null, "generated_by" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "business_report_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_business_report_deleted_at" ON "business_report" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_business_report_store_id_idempotency_key_unique" ON "business_report" ("store_id", "idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_business_report_store_id_kind_period_start" ON "business_report" ("store_id", "kind", "period_start") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "learning_record" ("id" text not null, "store_id" text not null, "decision_id" text not null, "agent_id" text not null, "rule_id" text not null, "outcome_met" boolean null, "observation" jsonb not null, "suggested_change" jsonb null, "proposal_status" text check ("proposal_status" in ('none', 'proposed', 'accepted', 'rejected')) not null default 'none', "decided_by" text null, "decided_at" timestamptz null, "decision_ref" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "learning_record_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_learning_record_deleted_at" ON "learning_record" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_learning_record_decision_id_unique" ON "learning_record" ("decision_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_learning_record_store_id_rule_id_created_at" ON "learning_record" ("store_id", "rule_id", "created_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "operating_cycle" ("id" text not null, "store_id" text not null, "kind" text check ("kind" in ('manual', 'scheduled')) not null, "idempotency_key" text not null, "status" text check ("status" in ('running', 'completed', 'paused', 'limit_reached', 'dead_lettered')) not null, "max_steps" integer not null, "max_runtime_ms" integer not null, "steps_done" integer not null default 0, "started_at" timestamptz not null, "finished_at" timestamptz null, "stop_reason" text null, "step_log" jsonb not null, "requested_by_type" text not null, "requested_by" text not null, "error_code" text null, "exception_id" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "operating_cycle_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_operating_cycle_deleted_at" ON "operating_cycle" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_operating_cycle_store_id_idempotency_key_unique" ON "operating_cycle" ("store_id", "idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_operating_cycle_store_id_unique" ON "operating_cycle" ("store_id") WHERE status = 'running' AND deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_operating_cycle_store_id_started_at" ON "operating_cycle" ("store_id", "started_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "business_decision" cascade;`)

    this.addSql(`drop table if exists "business_objective" cascade;`)

    this.addSql(`drop table if exists "business_report" cascade;`)

    this.addSql(`drop table if exists "learning_record" cascade;`)

    this.addSql(`drop table if exists "operating_cycle" cascade;`)
  }
}
