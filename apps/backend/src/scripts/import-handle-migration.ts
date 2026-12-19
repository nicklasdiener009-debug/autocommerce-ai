import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  migrateHandlesDown,
  migrateHandlesUp,
  setRedirectServing,
} from "../modules/catalogue-import/lib/handle-migration"
import { containerHandlePorts } from "../modules/catalogue-import/lib/handle-ports"

/**
 * Handle migration CLI (B127-07, IR-W2-118 M1, IR-W2-122):
 *
 *   pnpm --filter @autocommerce/backend catalogue:handles -- [up|down] [--dry]
 *   pnpm --filter @autocommerce/backend catalogue:handles -- redirects --channels sc_1,sc_2 [--off] [--dry]
 *
 * up (default) replaces the old `imp-<source>-<supplier id>` default handles
 * by `<title slug>-<random>` and records the old handle as a DARK redirect
 * row (not served). down restores them; run it before the schema down,
 * which drops the redirect table. redirects turns serving on (or off with
 * --off) for the products of the named sales channels: only for a store
 * whose old URLs are indexed, because a served redirect maps a supplier id
 * to a product. Idempotent. Prints counts and failed product ids only. Run
 * dry first.
 */
export function parseArgs(args: readonly string[] = []) {
  const dry = args.includes("--dry")
  const direction = args.includes("redirects")
    ? ("redirects" as const)
    : args.includes("down")
      ? ("down" as const)
      : ("up" as const)
  const at = args.indexOf("--channels")
  const channels =
    at >= 0 && typeof args[at + 1] === "string"
      ? args[at + 1]
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean)
      : []
  return { dry, direction, channels, serve: !args.includes("--off") }
}

export default async function importHandleMigration({
  container,
  args,
}: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const { dry, direction, channels, serve } = parseArgs(args)
  const ports = containerHandlePorts(container)
  const onError = (product_id: string, code: string) =>
    logger.warn(`catalogue:handles ${direction} failed ${product_id} ${code}`)
  const counts =
    direction === "up"
      ? await migrateHandlesUp(ports, { dry, onError })
      : direction === "down"
        ? await migrateHandlesDown(ports, { dry, onError })
        : await setRedirectServing(ports, { channels, serve, dry, onError })
  logger.info(
    `catalogue:handles ${direction} dry=${dry}${
      direction === "redirects" ? ` serve=${serve}` : ""
    } ${JSON.stringify(counts)}`
  )
}
