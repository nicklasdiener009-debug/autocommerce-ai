import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211225710 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "pricing_cost_profile" ("id" text not null, "store_id" text not null, "market" text not null, "currency" text not null, "rule_set" jsonb not null, "components" jsonb not null, "fee_schedule" jsonb null, "entered_by" text not null, "entered_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pricing_cost_profile_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_pricing_cost_profile_deleted_at" ON "pricing_cost_profile" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_pricing_cost_profile_store_id_entered_at" ON "pricing_cost_profile" ("store_id", "entered_at") WHERE deleted_at IS NULL;`
    )

    this.addSql(
      `alter table if exists "price_proposal" add column if not exists "apply_attempt" integer not null default 1, add column if not exists "claimed_by" text null;`
    )

    // Cost profiles are insert only (SEC-W2-01): a change is a new row, so a
    // proposal's stored inputs can always be traced to the profile it used.
    const t = "pricing_cost_profile"
    this.addSql(`drop trigger if exists "${t}_insert_only" on "${t}";`)
    this.addSql(
      `create trigger "${t}_insert_only" before update or delete on "${t}" for each row execute function "pricing_insert_only"();`
    )
    this.addSql(`drop trigger if exists "${t}_no_truncate" on "${t}";`)
    this.addSql(
      `create trigger "${t}_no_truncate" before truncate on "${t}" for each statement execute function "pricing_insert_only"();`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "pricing_cost_profile" cascade;`)

    this.addSql(
      `alter table if exists "price_proposal" drop column if exists "apply_attempt", drop column if exists "claimed_by";`
    )
  }
}
