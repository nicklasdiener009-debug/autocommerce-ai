import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  migrateHandlesDown,
  migrateHandlesUp,
} from "../modules/catalogue-import/lib/handle-migration"
import { containerHandlePorts } from "../modules/catalogue-import/lib/handle-ports"

/**
 * Handle migration CLI (B127-07, IR-W2-118 M1):
 *
 *   pnpm --filter @autocommerce/backend catalogue:handles -- [up|down] [--dry]
 *
 * up (default) replaces the old `imp-<source>-<supplier id>` default handles
 * by `<title slug>-<random>` and keeps the old URL as a permanent redirect;
 * down restores them. Idempotent. Prints counts only. Run dry first.
 */
export function parseArgs(args: readonly string[] = []) {
  const dry = args.includes("--dry")
  const down = args.includes("down")
  return { dry, direction: down ? ("down" as const) : ("up" as const) }
}

export default async function importHandleMigration({
  container,
  args,
}: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const { dry, direction } = parseArgs(args)
  const ports = containerHandlePorts(container)
  const counts =
    direction === "up"
      ? await migrateHandlesUp(ports, { dry })
      : await migrateHandlesDown(ports, { dry })
  logger.info(
    `catalogue:handles ${direction} dry=${dry} ${JSON.stringify(counts)}`
  )
}
