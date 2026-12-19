import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/**
 * B170-01 IR-206 M1: who holds a dead letter's replay claim and whether that
 * replay also holds the Stripe event claim, so a replay retaken after a crash
 * can tell its own earlier claim from a Stripe delivery's.
 */
export class Migration20261219060000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "stripe_dead_letter" add column if not exists "replay_token" text null, add column if not exists "event_claimed_by_replay" boolean not null default false;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "stripe_dead_letter" drop column if exists "replay_token", drop column if exists "event_claimed_by_replay";`
    )
  }
}
