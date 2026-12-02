import type { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { containerResearchDeps } from "../lib/research/medusa"
import { MAX_IDS, scoreCandidates } from "../lib/research/run"

/** Lifecycle actor of CLI runs (the lifecycle ID pattern allows [A-Za-z0-9_-]). */
export const SCORE_CLI_ACTOR_ID = "cli-research-score"

/**
 * Research scoring CLI (section 5.2), research-v1 unless RESEARCH_RULES_JSON
 * names another rule set:
 *
 *   pnpm --filter @autocommerce/backend research:score [<candidate_id> ...]
 *
 * Without IDs every non-archived candidate is scored. Research score, not a
 * demand forecast.
 */
const ID = /^[A-Za-z0-9_]{1,64}$/

export function parseScoreArgs(args: string[] = []): string[] | undefined {
  if (!args.length) return undefined
  if (args.length > MAX_IDS || args.some((a) => !ID.test(a))) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `usage: research:score [<candidate_id> ...] (at most ${MAX_IDS})`
    )
  }
  return args
}

export default async function researchScore({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const result = await scoreCandidates(containerResearchDeps(container), {
    candidate_ids: parseScoreArgs(args),
    actor: { actor_type: "system", actor_id: SCORE_CLI_ACTOR_ID },
  })
  logger.info(
    `research:score scored=${result.scored.length} disqualified=${result.disqualified.length} blocked=${result.blocked.length} transitions=${result.transitions.length}`
  )
  return result
}
