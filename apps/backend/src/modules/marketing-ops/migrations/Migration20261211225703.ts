import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/**
 * AG-013-02 review fixes: consent rows made under mock mail carry
 * `simulated` (SEC-W2-02), and consent and campaign events are append-only at
 * the database level (SEC-W2-03): UPDATE, DELETE and TRUNCATE are refused.
 */
export class Migration20261211225703 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "marketing_consent" add column if not exists "simulated" boolean not null default false;`
    )

    this.addSql(
      `create or replace function "marketing_ops_append_only"() returns trigger language plpgsql as $$ begin raise exception 'marketing_ops_append_only: % on % is not allowed', TG_OP, TG_TABLE_NAME; end $$;`
    )
    for (const table of ["marketing_consent", "marketing_campaign_event"]) {
      this.addSql(
        `drop trigger if exists "${table}_append_only" on "${table}";`
      )
      this.addSql(
        `create trigger "${table}_append_only" before update or delete on "${table}" for each row execute function "marketing_ops_append_only"();`
      )
      this.addSql(
        `drop trigger if exists "${table}_no_truncate" on "${table}";`
      )
      this.addSql(
        `create trigger "${table}_no_truncate" before truncate on "${table}" for each statement execute function "marketing_ops_append_only"();`
      )
    }
  }

  override async down(): Promise<void> {
    for (const table of ["marketing_consent", "marketing_campaign_event"]) {
      this.addSql(
        `drop trigger if exists "${table}_append_only" on "${table}";`
      )
      this.addSql(
        `drop trigger if exists "${table}_no_truncate" on "${table}";`
      )
    }
    this.addSql(`drop function if exists "marketing_ops_append_only"();`)
    this.addSql(
      `alter table if exists "marketing_consent" drop column if exists "simulated";`
    )
  }
}
