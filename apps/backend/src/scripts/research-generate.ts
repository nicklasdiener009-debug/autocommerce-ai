import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { containerResearchDeps } from "../lib/research/medusa"
import { generateCandidates } from "../lib/research/run"

/** Lifecycle actor of CLI runs (the lifecycle ID pattern allows [A-Za-z0-9_-]). */
export const GENERATE_CLI_ACTOR_ID = "cli-research-generate"

/**
 * Research candidate generation CLI (product-lifecycle.md section 5.2):
 *
 *   pnpm --filter @autocommerce/backend research:generate
 *
 * Idempotent: a second run creates nothing. Prints counts and IDs only.
 */
export default async function researchGenerate({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const result = await generateCandidates(containerResearchDeps(container), {
    actor_type: "system",
    actor_id: GENERATE_CLI_ACTOR_ID,
  })
  logger.info(`research:generate ${JSON.stringify(result)}`)
  return result
}
