import { model } from "@medusajs/framework/utils"

/**
 * Durable alert state (AG-015-23): one row per key ("state", "active",
 * "readyfail"), value is small JSON. Replaces the cache module so dedupe
 * survives restarts without Redis.
 */
const OpsAlertKv = model.define("ops_alert_kv", {
  id: model.text().primaryKey(),
  value: model.json(),
})

export default OpsAlertKv
