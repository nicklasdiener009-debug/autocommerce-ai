import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/**
 * FINAL-03: experiment design fields (PROMPT-012 item 59) and the two
 * profitability alert kinds (item 60). Existing experiments keep an empty
 * design object; they stay designs and never run.
 */
export class Migration20261219120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "price_experiment" add column if not exists "design" jsonb not null default '{}'::jsonb;`
    )
    this.addSql(
      `alter table "pricing_alert" drop constraint if exists "pricing_alert_kind_check";`
    )
    this.addSql(
      `alter table "pricing_alert" add constraint "pricing_alert_kind_check" check ("kind" in ('margin_below_minimum', 'cost_data_missing', 'exchange_rate_stale', 'refund_rate_high', 'shipping_cost_changed'));`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table "pricing_alert" drop constraint if exists "pricing_alert_kind_check";`
    )
    this.addSql(
      `alter table "pricing_alert" add constraint "pricing_alert_kind_check" check ("kind" in ('margin_below_minimum', 'cost_data_missing', 'exchange_rate_stale'));`
    )
    this.addSql(
      `alter table "price_experiment" drop column if exists "design";`
    )
  }
}
