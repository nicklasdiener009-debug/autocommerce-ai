import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** Cart binding and attention marker (checkout-hardening.md section 1). */
export class Migration20261127041700 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "order_access" add column if not exists "binding_hash" text null, add column if not exists "bound_session_id" text null, add column if not exists "attention_reason" text null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "order_access" drop column if exists "binding_hash", drop column if exists "bound_session_id", drop column if exists "attention_reason";`
    )
  }
}
