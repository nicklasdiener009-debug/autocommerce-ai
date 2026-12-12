import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212092729 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_budget_reservation_state_created_at" ON "budget_reservation" ("state", "created_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_budget_reservation_store_id_created_at" ON "budget_reservation" ("store_id", "created_at") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `drop index if exists "IDX_budget_reservation_state_created_at";`
    )
    this.addSql(
      `drop index if exists "IDX_budget_reservation_store_id_created_at";`
    )
  }
}
