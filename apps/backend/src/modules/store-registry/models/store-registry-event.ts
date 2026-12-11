import { model } from "@medusajs/framework/utils"

/**
 * Append-only history of a registry entry: creation, status changes (with
 * the governance decision that allowed an activation), configuration
 * changes. `idempotency_key` makes an activation repeat a no-op.
 */
const StoreRegistryEvent = model
  .define("store_registry_event", {
    id: model.id({ prefix: "acsrev" }).primaryKey(),
    store_id: model.text(),
    kind: model.enum([
      "created",
      "status_changed",
      "config_changed",
      "supplier_rules_changed",
      "activation_failed",
    ]),
    from_status: model.text().nullable(),
    to_status: model.text().nullable(),
    actor_type: model.enum(["admin", "system", "agent"]),
    actor_id: model.text(),
    policy_version: model.text().nullable(),
    approval_id: model.text().nullable(),
    reservation_id: model.text().nullable(),
    idempotency_key: model.text().nullable(),
  })
  .indexes([
    { on: ["store_id", "created_at"] },
    {
      name: "IDX_store_registry_event_idempotency",
      on: ["idempotency_key"],
      unique: true,
      where: "idempotency_key IS NOT NULL AND deleted_at IS NULL",
    },
  ])

export default StoreRegistryEvent
