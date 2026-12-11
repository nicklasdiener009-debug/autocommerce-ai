import type { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { containerValidationDeps } from "../lib/validation/run/medusa"
import { runValidation } from "../lib/validation/run/run"

/** Lifecycle actor of CLI runs (the lifecycle ID pattern allows [A-Za-z0-9_-]). */
export const VALIDATION_CLI_ACTOR_ID = "cli-validation-run"

/**
 * Validation CLI (product-lifecycle.md section 7.1), one link per call:
 *
 *   pnpm --filter @autocommerce/backend validation:run <link_id> <store_id>
 *
 * A run is per link and store (section 7.2); a store is required.
 * Attestations and entered costs need a signed-in admin, so they are not
 * possible here.
 */
const ID = /^[A-Za-z0-9_-]{1,128}$/

export function parseValidationArgs(args: string[] = []): {
  link_id: string
  store_id: string
} {
  if (args.length !== 2 || !args.every((a) => ID.test(a)))
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "usage: validation:run <link_id> <store_id>"
    )
  return { link_id: args[0], store_id: args[1] }
}

export default async function validationRun({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const { link_id, store_id } = parseValidationArgs(args)
  const r = await runValidation(
    containerValidationDeps(container),
    link_id,
    { actor_type: "system", actor_id: VALIDATION_CLI_ACTOR_ID },
    store_id
  )
  logger.info(
    `validation:run link=${link_id} store=${store_id} run=${r.run.id} status=${r.run.status} eligible=${r.eligible} reason=${r.reason ?? "none"} state=${r.lifecycle_state}`
  )
  return r
}
