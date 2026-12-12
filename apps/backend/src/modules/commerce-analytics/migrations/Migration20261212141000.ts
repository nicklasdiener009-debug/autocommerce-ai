import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** 4.7.2 (PROPOSED): shipping refund on the order refund record. */
export class Migration20261212141000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "measurement_order_refund" add column if not exists "shipping_refund_minor" text null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "measurement_order_refund" drop column if exists "shipping_refund_minor";`
    )
  }
}
