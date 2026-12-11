import type { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { checkExpiry } from "../lib/validation/expiry/check"
import { containerSweepDeps } from "../lib/validation/expiry/medusa"
import { sweepExpiry } from "../lib/validation/expiry/sweep"

/** Lifecycle actor of CLI runs (the lifecycle ID pattern allows [A-Za-z0-9_-]). */
export const EXPIRE_CLI_ACTOR_ID = "cli-validation-expire"

/**
 * Validation expiry CLI (product-lifecycle.md section 7.1), for one link or
 * for every link in state 5:
 *
 *   pnpm --filter @autocommerce/backend validation:expire <link_id>|all [dry-run]
 *
 * `dry-run` reports what would happen and changes nothing.
 */
const ID = /^[A-Za-z0-9_-]{1,128}$/

export function parseExpireArgs(args: string[] = []): {
  /** Null for the whole sweep. */
  link_id: string | null
  dry_run: boolean
} {
  const [target, flag] = args
  if (
    args.length < 1 ||
    args.length > 2 ||
    !ID.test(target) ||
    target === "dry-run" ||
    (flag !== undefined && flag !== "dry-run")
  )
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "usage: validation:expire <link_id>|all [dry-run]"
    )
  return {
    link_id: target === "all" ? null : target,
    dry_run: flag === "dry-run",
  }
}

export default async function validationExpire({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const { link_id, dry_run } = parseExpireArgs(args)
  const deps = containerSweepDeps(container)
  const opts = {
    actor: { actor_type: "system" as const, actor_id: EXPIRE_CLI_ACTOR_ID },
    dry_run,
  }
  const prefix = `validation:expire${dry_run ? " (dry run)" : ""}`
  if (link_id) {
    const r = await checkExpiry(deps, link_id, opts)
    logger.info(
      `${prefix} link=${link_id} run=${r.run_id ?? "none"} outcome=${r.outcome} reasons=${r.reasons.join(",") || "none"} transition=${r.transition ? `${r.transition.from}->${r.transition.to}` : "none"}`
    )
    return r
  }
  const { counts } = await sweepExpiry(deps, opts)
  logger.info(
    `${prefix} ${Object.entries(counts)
      .map(([k, v]) => `${k}=${v}`)
      .join(" ")}`
  )
  if (counts.errors) process.exitCode = 1
  return counts
}
