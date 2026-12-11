import { clientIp, envInt, rateLimit } from "../../../../lib/rate-limit"

/** Storefront config store route (brief AG-014-01 deliverable 3, lead-approved store route). */
export const STOREFRONT_CONFIG_PATH = "/store/ac/storefront-config"

export const storefrontConfigRateLimit = rateLimit({
  name: "storefront_config_ip",
  limit: () => envInt("STOREFRONT_CONFIG_RATE_LIMIT", 120),
  failMode: "closed",
  key: (req) => clientIp(req),
})
