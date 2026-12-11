import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211175023 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "budget_reservation" drop constraint if exists "budget_reservation_account_id_idempotency_key_unique";`
    )
    this.addSql(
      `alter table if exists "budget_limit" drop constraint if exists "budget_limit_account_id_version_unique";`
    )
    this.addSql(
      `alter table if exists "budget_account" drop constraint if exists "budget_account_account_key_unique";`
    )
    this.addSql(
      `alter table if exists "authorization_decision" drop constraint if exists "authorization_decision_idempotency_key_unique";`
    )
    this.addSql(
      `create table if not exists "action_approval" ("id" text not null, "action" text not null, "effect_mode" text check ("effect_mode" in ('live', 'simulation')) not null, "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) not null, "actor_id" text not null, "store_id" text null, "resource_type" text not null, "resource_id" text not null, "params_hash" text not null, "params_view" jsonb not null, "amount_minor" numeric null, "currency" text null, "reason_code" text not null, "evidence" jsonb not null, "expires_at" timestamptz not null, "decision" text check ("decision" in ('pending', 'approved', 'rejected', 'revision_requested', 'cancelled', 'expired')) not null, "decided_by" text null, "decided_at" timestamptz null, "decision_reason_code" text null, "consumed_at" timestamptz null, "consumed_by_key" text null, "raw_amount_minor" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "action_approval_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_action_approval_deleted_at" ON "action_approval" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_action_approval_decision_expires_at" ON "action_approval" ("decision", "expires_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_action_approval_store_id" ON "action_approval" ("store_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_action_approval_params_hash" ON "action_approval" ("params_hash") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "authorization_decision" ("id" text not null, "idempotency_key" text not null, "request_hash" text not null, "action" text not null, "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) not null, "actor_id" text not null, "store_id" text null, "reasons" jsonb not null, "level" integer null, "setting_id" text null, "approval_id" text null, "reservation_ids" jsonb not null, "policy_version" text not null, "decided_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "authorization_decision_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_authorization_decision_deleted_at" ON "authorization_decision" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_authorization_decision_idempotency_key_unique" ON "authorization_decision" ("idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_authorization_decision_action_decided_at" ON "authorization_decision" ("action", "decided_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "autonomy_setting" ("id" text not null, "scope_key" text not null, "action" text not null, "agent_id" text null, "store_id" text null, "market" text null, "supplier_id" text null, "risk" text check ("risk" in ('low', 'medium', 'high')) null, "level" integer not null, "max_amount_minor" numeric null, "currency" text null, "set_by" text not null, "set_at" timestamptz not null, "decision_ref" text null, "raw_max_amount_minor" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "autonomy_setting_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_autonomy_setting_deleted_at" ON "autonomy_setting" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_autonomy_setting_action_scope_key_set_at" ON "autonomy_setting" ("action", "scope_key", "set_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "budget_account" ("id" text not null, "account_key" text not null, "category" text check ("category" in ('ai', 'advertising', 'supplier_purchase', 'refund', 'infrastructure', 'other')) not null, "mode" text check ("mode" in ('real', 'simulation')) not null, "store_id" text null, "period" text check ("period" in ('day', 'month', 'total')) not null, "period_start" timestamptz not null, "currency" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "budget_account_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_budget_account_deleted_at" ON "budget_account" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_budget_account_account_key_unique" ON "budget_account" ("account_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_budget_account_category_mode_currency_store_id" ON "budget_account" ("category", "mode", "currency", "store_id") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "budget_limit" ("id" text not null, "account_id" text not null, "limit_minor" numeric not null, "version" integer not null, "set_by" text not null, "set_at" timestamptz not null, "decision_ref" text null, "raw_limit_minor" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "budget_limit_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_budget_limit_deleted_at" ON "budget_limit" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_budget_limit_account_id_version_unique" ON "budget_limit" ("account_id", "version") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "budget_reservation" ("id" text not null, "account_id" text not null, "idempotency_key" text not null, "amount_minor" numeric not null, "currency" text not null, "state" text check ("state" in ('reserved', 'committed', 'confirmed', 'released', 'uncertain')) not null, "action" text not null, "store_id" text null, "overrun_at" timestamptz null, "raw_amount_minor" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "budget_reservation_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_budget_reservation_deleted_at" ON "budget_reservation" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_budget_reservation_account_id_idempotency_key_unique" ON "budget_reservation" ("account_id", "idempotency_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_budget_reservation_account_id_state_created_at" ON "budget_reservation" ("account_id", "state", "created_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_budget_reservation_idempotency_key" ON "budget_reservation" ("idempotency_key") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `create table if not exists "pause_switch_event" ("id" text not null, "scope_key" text not null, "scope" text check ("scope" in ('global', 'store', 'agent', 'action_category', 'supplier_orders', 'advertising', 'price_changes', 'publication', 'customer_messages')) not null, "target" text null, "active" boolean not null, "reason" text not null, "set_by_type" text check ("set_by_type" in ('admin', 'system', 'agent')) not null, "set_by" text not null, "set_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pause_switch_event_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_pause_switch_event_deleted_at" ON "pause_switch_event" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_pause_switch_event_scope_key_set_at" ON "pause_switch_event" ("scope_key", "set_at") WHERE deleted_at IS NULL;`
    )

    // commerce-operations.md 6.4: the account tuple is unique with NULLS NOT
    // DISTINCT (store_id null = global). account_key enforces the same tuple;
    // this index states it in the database too (Postgres 15+).
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_budget_account_tuple_unique" ON "budget_account" ("category", "mode", "store_id", "period", "period_start", "currency") NULLS NOT DISTINCT WHERE deleted_at IS NULL;`
    )

    // Seeds (6.4, D-014): the real ai budget is 0 EUR; simulated actions
    // reserve only against simulation accounts, one per category with a fixed
    // test limit of 1,000,000 minor units in EUR. All global, period total.
    this.addSql(
      `insert into "budget_account" ("id", "account_key", "category", "mode", "store_id", "period", "period_start", "currency") values ('gbac_seed_ai_real_eur', '["ai","real",null,"total","1970-01-01T00:00:00.000Z","eur"]', 'ai', 'real', null, 'total', '1970-01-01T00:00:00.000Z', 'eur') on conflict do nothing;`
    )
    this.addSql(
      `insert into "budget_limit" ("id", "account_id", "limit_minor", "raw_limit_minor", "version", "set_by", "set_at", "decision_ref") select 'gbli_seed_ai_real_eur', 'gbac_seed_ai_real_eur', 0, '{"value":"0","precision":20}'::jsonb, 1, 'system:seed', now(), 'D-014' where not exists (select 1 from "budget_limit" where "account_id" = 'gbac_seed_ai_real_eur');`
    )
    this.addSql(
      `insert into "budget_account" ("id", "account_key", "category", "mode", "store_id", "period", "period_start", "currency") values ('gbac_seed_ai_simulation_eur', '["ai","simulation",null,"total","1970-01-01T00:00:00.000Z","eur"]', 'ai', 'simulation', null, 'total', '1970-01-01T00:00:00.000Z', 'eur') on conflict do nothing;`
    )
    this.addSql(
      `insert into "budget_limit" ("id", "account_id", "limit_minor", "raw_limit_minor", "version", "set_by", "set_at", "decision_ref") select 'gbli_seed_ai_simulation_eur', 'gbac_seed_ai_simulation_eur', 1000000, '{"value":"1000000","precision":20}'::jsonb, 1, 'system:seed', now(), null where not exists (select 1 from "budget_limit" where "account_id" = 'gbac_seed_ai_simulation_eur');`
    )
    this.addSql(
      `insert into "budget_account" ("id", "account_key", "category", "mode", "store_id", "period", "period_start", "currency") values ('gbac_seed_advertising_simulation_eur', '["advertising","simulation",null,"total","1970-01-01T00:00:00.000Z","eur"]', 'advertising', 'simulation', null, 'total', '1970-01-01T00:00:00.000Z', 'eur') on conflict do nothing;`
    )
    this.addSql(
      `insert into "budget_limit" ("id", "account_id", "limit_minor", "raw_limit_minor", "version", "set_by", "set_at", "decision_ref") select 'gbli_seed_advertising_simulation_eur', 'gbac_seed_advertising_simulation_eur', 1000000, '{"value":"1000000","precision":20}'::jsonb, 1, 'system:seed', now(), null where not exists (select 1 from "budget_limit" where "account_id" = 'gbac_seed_advertising_simulation_eur');`
    )
    this.addSql(
      `insert into "budget_account" ("id", "account_key", "category", "mode", "store_id", "period", "period_start", "currency") values ('gbac_seed_supplier_purchase_simulation_eur', '["supplier_purchase","simulation",null,"total","1970-01-01T00:00:00.000Z","eur"]', 'supplier_purchase', 'simulation', null, 'total', '1970-01-01T00:00:00.000Z', 'eur') on conflict do nothing;`
    )
    this.addSql(
      `insert into "budget_limit" ("id", "account_id", "limit_minor", "raw_limit_minor", "version", "set_by", "set_at", "decision_ref") select 'gbli_seed_supplier_purchase_simulation_eur', 'gbac_seed_supplier_purchase_simulation_eur', 1000000, '{"value":"1000000","precision":20}'::jsonb, 1, 'system:seed', now(), null where not exists (select 1 from "budget_limit" where "account_id" = 'gbac_seed_supplier_purchase_simulation_eur');`
    )
    this.addSql(
      `insert into "budget_account" ("id", "account_key", "category", "mode", "store_id", "period", "period_start", "currency") values ('gbac_seed_refund_simulation_eur', '["refund","simulation",null,"total","1970-01-01T00:00:00.000Z","eur"]', 'refund', 'simulation', null, 'total', '1970-01-01T00:00:00.000Z', 'eur') on conflict do nothing;`
    )
    this.addSql(
      `insert into "budget_limit" ("id", "account_id", "limit_minor", "raw_limit_minor", "version", "set_by", "set_at", "decision_ref") select 'gbli_seed_refund_simulation_eur', 'gbac_seed_refund_simulation_eur', 1000000, '{"value":"1000000","precision":20}'::jsonb, 1, 'system:seed', now(), null where not exists (select 1 from "budget_limit" where "account_id" = 'gbac_seed_refund_simulation_eur');`
    )
    this.addSql(
      `insert into "budget_account" ("id", "account_key", "category", "mode", "store_id", "period", "period_start", "currency") values ('gbac_seed_infrastructure_simulation_eur', '["infrastructure","simulation",null,"total","1970-01-01T00:00:00.000Z","eur"]', 'infrastructure', 'simulation', null, 'total', '1970-01-01T00:00:00.000Z', 'eur') on conflict do nothing;`
    )
    this.addSql(
      `insert into "budget_limit" ("id", "account_id", "limit_minor", "raw_limit_minor", "version", "set_by", "set_at", "decision_ref") select 'gbli_seed_infrastructure_simulation_eur', 'gbac_seed_infrastructure_simulation_eur', 1000000, '{"value":"1000000","precision":20}'::jsonb, 1, 'system:seed', now(), null where not exists (select 1 from "budget_limit" where "account_id" = 'gbac_seed_infrastructure_simulation_eur');`
    )
    this.addSql(
      `insert into "budget_account" ("id", "account_key", "category", "mode", "store_id", "period", "period_start", "currency") values ('gbac_seed_other_simulation_eur', '["other","simulation",null,"total","1970-01-01T00:00:00.000Z","eur"]', 'other', 'simulation', null, 'total', '1970-01-01T00:00:00.000Z', 'eur') on conflict do nothing;`
    )
    this.addSql(
      `insert into "budget_limit" ("id", "account_id", "limit_minor", "raw_limit_minor", "version", "set_by", "set_at", "decision_ref") select 'gbli_seed_other_simulation_eur', 'gbac_seed_other_simulation_eur', 1000000, '{"value":"1000000","precision":20}'::jsonb, 1, 'system:seed', now(), null where not exists (select 1 from "budget_limit" where "account_id" = 'gbac_seed_other_simulation_eur');`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "action_approval" cascade;`)

    this.addSql(`drop table if exists "authorization_decision" cascade;`)

    this.addSql(`drop table if exists "autonomy_setting" cascade;`)

    this.addSql(`drop table if exists "budget_account" cascade;`)

    this.addSql(`drop table if exists "budget_limit" cascade;`)

    this.addSql(`drop table if exists "budget_reservation" cascade;`)

    this.addSql(`drop table if exists "pause_switch_event" cascade;`)
  }
}
