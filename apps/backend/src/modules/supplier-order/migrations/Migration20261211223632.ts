import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261211223632 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "shipment" add column if not exists "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) null, add column if not exists "actor_id" text null, add column if not exists "request_hash" text null;`
    )

    this.addSql(
      `alter table if exists "shipment_status_event" add column if not exists "actor_type" text check ("actor_type" in ('admin', 'system', 'agent')) null, add column if not exists "actor_id" text null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "shipment" drop column if exists "actor_type", drop column if exists "actor_id", drop column if exists "request_hash";`
    )

    this.addSql(
      `alter table if exists "shipment_status_event" drop column if exists "actor_type", drop column if exists "actor_id";`
    )
  }
}
