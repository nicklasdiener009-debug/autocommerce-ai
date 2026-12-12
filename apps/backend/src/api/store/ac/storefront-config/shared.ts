import type { MedusaRequest } from "@medusajs/framework/http"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"

/** Storefront config store route (brief AG-014-01 deliverable 3, lead-approved store route). */
export const STOREFRONT_CONFIG_PATH = "/store/ac/storefront-config"

/** Requests per window and client IP (env STOREFRONT_CONFIG_RATE_LIMIT, default 120). */
export const storefrontConfigLimit = () =>
  envInt("STOREFRONT_CONFIG_RATE_LIMIT", 120)
export const storefrontConfigKey = (req: MedusaRequest) => clientIpKey(req)

export const storefrontConfigRateLimit = rateLimit({
  name: "storefront_config_ip",
  limit: storefrontConfigLimit,
  failMode: "closed",
  key: storefrontConfigKey,
})
