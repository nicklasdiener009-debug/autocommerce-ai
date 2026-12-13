import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212092729 extends Migration {
  override async up(): Promise<void> {
    // migration-safety: index on a pre-launch table (no production rows, migrations not released); CONCURRENTLY cannot run in Medusa's migration transaction
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_budget_reservation_state_created_at" ON "budget_reservation" ("state", "created_at") WHERE deleted_at IS NULL;`
    )
    // migration-safety: index on a pre-launch table (no production rows, migrations not released); CONCURRENTLY cannot run in Medusa's migration transaction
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
