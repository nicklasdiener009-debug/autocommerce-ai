import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { STORE_LAUNCH_MODULE } from "../modules/store-launch"

/**
 * Confirms a restart of both processes (AG-015-42, launch rehearsal F-05):
 *
 *   docker compose stop backend worker
 *   docker compose run --rm backend npx --no-install medusa exec ./src/scripts/store-restarted.js
 *   docker compose up -d
 *
 * A store's first price sets `restart_required` (Medusa caches price rule
 * names per process), and readiness refuses a launch until it is cleared.
 * No route clears it (section 7.2). This script clears it for every store,
 * or only for `STORE_IDS` (comma separated), and is only true when the API
 * server and the worker are STOPPED while it runs and start afterwards: the
 * operator confirms that by running it in that window. Prints IDs only.
 */

type Profiles = {
  listStores(): Promise<{ id: string; restart_required: boolean }[]>
  markRestarted(id: string): Promise<unknown>
}
type Logger = { info(m: string): void; warn(m: string): void }

export async function markStoresRestarted(
  profiles: Profiles,
  only: string[] | null
): Promise<{ cleared: string[]; unknown: string[] }> {
  const stores = await profiles.listStores()
  const known = new Set(stores.map((s) => s.id))
  const cleared: string[] = []
  for (const s of stores) {
    if (!s.restart_required) continue
    if (only && !only.includes(s.id)) continue
    await profiles.markRestarted(s.id)
    cleared.push(s.id)
  }
  return { cleared, unknown: (only ?? []).filter((id) => !known.has(id)) }
}

export const parseStoreIds = (raw: string | undefined): string[] | null => {
  const ids = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  return ids.length ? ids : null
}

export default async function storeRestarted({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const { cleared, unknown } = await markStoresRestarted(
    container.resolve(STORE_LAUNCH_MODULE) as unknown as Profiles,
    parseStoreIds(process.env.STORE_IDS)
  )
  if (unknown.length)
    logger.warn(`[store-restarted] unknown store ids: ${unknown.join(",")}`)
  logger.info(
    `[store-restarted] cleared restart_required: ${cleared.length ? cleared.join(",") : "none"}`
  )
}
