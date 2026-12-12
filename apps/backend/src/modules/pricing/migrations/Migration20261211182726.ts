import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211182726 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "pricing_alert" drop constraint if exists "pricing_alert_dedupe_key_unique";`
    )
    this.addSql(
      `alter table if exists "price_proposal" drop constraint if exists "price_proposal_idempotency_key_unique";`
    )
    this.addSql(
      `alter table if exists "price_history" drop constraint if exists "price_history_proposal_id_unique";`
    )
    this.addSql(
      `alter table if exists "competitor_observation" drop constraint if exists "competitor_observation_idempotency_key_unique";`
    )
    this.addSql(
      `create table if not exists "competitor_observation" ("id" text not null, "store_id" text not null, "variant_id" text not null, "source_id" text not null, "source_ref" text not null, "kind" text check ("kind" in ('live', 'simulation')) not null, "price_minor" integer not null, "currency" text not null, "observed_at" timestamptz not null, "idempotency_key" text not null, "recorded_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "competitor_observation_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_competitor_observation_idempotency_key_unique" ON "competitor_observation" ("idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_competitor_observation_deleted_at" ON "competitor_observation" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_competitor_observation_store_id_variant_id_observed_at" ON "competitor_observation" ("store_id", "variant_id", "observed_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "price_experiment" ("id" text not null, "store_id" text not null, "variant_id" text not null, "name" text not null, "metric" text check ("metric" in ('conversion_rate', 'contribution_per_order')) not null, "arms" jsonb not null, "status" text check ("status" in ('design', 'cancelled')) not null default 'design', "created_by" text not null, "cancelled_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "price_experiment_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_price_experiment_deleted_at" ON "price_experiment" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_price_experiment_store_id_status" ON "price_experiment" ("store_id", "status") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "price_history" ("id" text not null, "store_id" text not null, "variant_id" text not null, "region_id" text null, "currency" text not null, "old_minor" integer not null, "new_minor" integer not null, "proposal_id" text not null, "prev_history_id" text null, "applied_by" text not null, "applied_at" timestamptz not null, "policy_version" text not null, "approval_id" text null, "verification" text check ("verification" in ('verified', 'mismatch')) not null, "verified_minor" integer null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "price_history_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_price_history_proposal_id_unique" ON "price_history" ("proposal_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_price_history_deleted_at" ON "price_history" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_price_history_store_id_variant_id_region_id_applied_at" ON "price_history" ("store_id", "variant_id", "region_id", "applied_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "price_proposal" ("id" text not null, "store_id" text not null, "variant_id" text not null, "region_id" text null, "currency" text not null, "market" text not null, "current_minor" integer not null, "proposed_minor" integer not null, "source" text check ("source" in ('recommendation', 'admin', 'rollback')) not null, "reason_code" text not null, "status" text check ("status" in ('proposed', 'applying', 'applied', 'rejected', 'stale')) not null default 'proposed', "preview" jsonb not null, "inputs" jsonb not null, "cost_observed_at" timestamptz not null, "rollback_of_history_id" text null, "idempotency_key" text not null, "created_by" text not null, "decided_by" text null, "decided_at" timestamptz null, "policy_version" text null, "approval_id" text null, "conflict_minor" integer null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "price_proposal_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_price_proposal_idempotency_key_unique" ON "price_proposal" ("idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_price_proposal_deleted_at" ON "price_proposal" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_price_proposal_store_id_status" ON "price_proposal" ("store_id", "status") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_price_proposal_store_id_variant_id_region_id" ON "price_proposal" ("store_id", "variant_id", "region_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "pricing_alert" ("id" text not null, "store_id" text not null, "variant_id" text not null, "region_id" text null, "kind" text check ("kind" in ('margin_below_minimum', 'cost_data_missing', 'exchange_rate_stale')) not null, "severity" text check ("severity" in ('low', 'medium', 'high')) not null, "status" text check ("status" in ('open', 'resolved')) not null default 'open', "dedupe_key" text not null, "details" jsonb not null, "exception_id" text null, "first_seen_at" timestamptz not null, "last_seen_at" timestamptz not null, "resolved_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pricing_alert_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_pricing_alert_deleted_at" ON "pricing_alert" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_pricing_alert_store_id_status" ON "pricing_alert" ("store_id", "status") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pricing_alert_dedupe_key_unique" ON "pricing_alert" ("dedupe_key") WHERE status = 'open' AND deleted_at IS NULL;`
    )

    // Optimistic concurrency in the database too (commerce-operations.md
    // 7.3): each price has one chain of changes, so two applies that read the
    // same newest entry cannot both append.
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_price_history_chain_unique" ON "price_history" ("store_id", "variant_id", (coalesce("region_id", '')), "prev_history_id") NULLS NOT DISTINCT WHERE deleted_at IS NULL;`
    )
    // History and competitor observations are insert only: any UPDATE,
    // DELETE or TRUNCATE raises. A rollback is a new proposal and entry.
    this.addSql(
      `create or replace function "pricing_insert_only"() returns trigger language plpgsql as $$ begin raise exception 'pricing_insert_only: % on % is not allowed', TG_OP, TG_TABLE_NAME; end $$;`
    )
    for (const table of ["price_history", "competitor_observation"]) {
      this.addSql(
        `drop trigger if exists "${table}_insert_only" on "${table}";`
      )
      this.addSql(
        `create trigger "${table}_insert_only" before update or delete on "${table}" for each row execute function "pricing_insert_only"();`
      )
      this.addSql(
        `drop trigger if exists "${table}_no_truncate" on "${table}";`
      )
      this.addSql(
        `create trigger "${table}_no_truncate" before truncate on "${table}" for each statement execute function "pricing_insert_only"();`
      )
    }
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "competitor_observation" cascade;`)

    this.addSql(`drop table if exists "price_experiment" cascade;`)

    this.addSql(`drop table if exists "price_history" cascade;`)

    this.addSql(`drop table if exists "price_proposal" cascade;`)

    this.addSql(`drop table if exists "pricing_alert" cascade;`)

    this.addSql(`drop function if exists "pricing_insert_only"();`)
  }
}
