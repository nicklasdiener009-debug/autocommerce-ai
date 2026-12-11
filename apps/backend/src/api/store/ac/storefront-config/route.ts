import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { publicStorefrontConfig } from "../../../../lib/store-registry"
import { registry } from "../../../../workflows/store-registry"

type KeyContext = { key?: string; sales_channel_ids?: unknown }

/**
 * GET /store/ac/storefront-config — the storefront configuration of the
 * store the publishable key belongs to. Medusa's store middleware requires
 * the key; the store comes only from that key's single sales channel (never
 * from a query or header), so one store's key can never read another
 * store's config. A key linked to zero or several channels is refused, an
 * unregistered, draft or archived store is 404 (staging, active and paused
 * stores are served, with their status, so a paused storefront can show it is closed). Only allow-listed fields are sent.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const ctx = (req as MedusaRequest & { publishable_key_context?: KeyContext })
    .publishable_key_context
  const channels = Array.isArray(ctx?.sales_channel_ids)
    ? (ctx!.sales_channel_ids as unknown[])
    : []
  if (channels.length !== 1 || typeof channels[0] !== "string") {
    res.status(400).json({
      code: "publishable_key_scope_invalid",
      message: "the publishable key must belong to exactly one sales channel",
    })
    return
  }
  const entry = await registry(req.scope).findEntryByChannel(channels[0])
  if (!entry || entry.status === "archived" || entry.status === "draft") {
    res
      .status(404)
      .json({ code: "store_not_found", message: "store not found" })
    return
  }
  res.set("Cache-Control", "no-store")
  res.json({ storefront_config: publicStorefrontConfig(entry) })
}
