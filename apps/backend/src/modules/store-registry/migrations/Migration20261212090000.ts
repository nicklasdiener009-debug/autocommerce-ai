import { Migration } from "@medusajs/framework/mikro-orm/migrations"
import { EVENT_APPEND_ONLY_DOWN, EVENT_APPEND_ONLY_UP } from "../event-guard"

export class Migration20261212090000 extends Migration {
  override async up(): Promise<void> {
    for (const sql of EVENT_APPEND_ONLY_UP) this.addSql(sql)
  }

  override async down(): Promise<void> {
    for (const sql of EVENT_APPEND_ONLY_DOWN) this.addSql(sql)
  }
}
