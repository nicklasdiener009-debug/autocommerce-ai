import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** B148-02: suppliers may use the xml_feed integration type. */
export class Migration20261213050000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "supplier" drop constraint if exists "supplier_integration_type_check";`
    )
    this.addSql(
      `alter table if exists "supplier" add constraint "supplier_integration_type_check" check ("integration_type" in ('csv_feed', 'json_feed', 'xml_feed', 'rest_api'));`
    )
  }

  override async down(): Promise<void> {
    // Refuses while an xml_feed supplier exists: change or delete it first.
    this.addSql(
      `alter table if exists "supplier" drop constraint if exists "supplier_integration_type_check";`
    )
    this.addSql(
      `alter table if exists "supplier" add constraint "supplier_integration_type_check" check ("integration_type" in ('csv_feed', 'json_feed', 'rest_api'));`
    )
  }
}
