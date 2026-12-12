import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { CommerceCeoError } from "../../lib/commerce-ceo/errors"
import type { GovernanceActor } from "../../lib/ops/governance-port"
import type { CycleRow } from "../../modules/commerce-ceo/service"
import {
  claimCycle,
  openDeadLetter,
  resolveDeps,
  runClaimedCycle,
  type StartCycleInput,
} from "./run"

/**
 * The operating cycle on Medusa's workflow engine (6.8). Two steps: claim
 * (idempotent per store and key, concurrency 1 per store) and run (bounded
 * by max steps, max runtime and the governance pause; a failing agent step
 * dead-letters the cycle inside the step). If the run step itself fails,
 * the claim step's compensation dead-letters the cycle, so no cycle stays
 * `running`.
 */
export const COMMERCE_CEO_CYCLE_WORKFLOW = "commerce-ceo-operating-cycle"

type Input = StartCycleInput & { actor: GovernanceActor }
type Claimed = { cycle: CycleRow; created: boolean }

export const claimCycleStep = createStep(
  "commerce-ceo-claim-cycle",
  async (input: Input, { container }) => {
    const { actor, ...rest } = input
    const claimed = await claimCycle(resolveDeps(container), rest, actor)
    return new StepResponse<Claimed, { id: string; store_id: string } | null>(
      claimed,
      claimed.created
        ? { id: claimed.cycle.id, store_id: claimed.cycle.store_id }
        : null
    )
  },
  async (ref, { container }) => {
    if (!ref) return
    const deps = resolveDeps(container)
    const dead = await deps.ceo.deadLetterCycle(
      ref.id,
      ref.store_id,
      "workflow_failed",
      []
    )
    if (dead.status === "dead_lettered" && !dead.exception_id)
      await openDeadLetter(deps, dead)
  }
)

export const runCycleStep = createStep(
  "commerce-ceo-run-cycle",
  async (claimed: Claimed, { container }) => {
    if (!claimed.created || claimed.cycle.status !== "running") {
      return new StepResponse(claimed)
    }
    const cycle = await runClaimedCycle(resolveDeps(container), claimed.cycle)
    return new StepResponse({ cycle, created: true })
  }
)

export const commerceCeoCycleWorkflow = createWorkflow(
  COMMERCE_CEO_CYCLE_WORKFLOW,
  (input: Input) => {
    const claimed = claimCycleStep(input)
    const cycle = runCycleStep(claimed)
    return new WorkflowResponse(cycle)
  }
)

/** Runs one cycle through the workflow engine; `created: false` = the key's earlier cycle. */
export async function runOperatingCycle(
  container: { resolve: (key: string) => unknown },
  input: StartCycleInput,
  actor: GovernanceActor
): Promise<Claimed> {
  try {
    const { result } = await commerceCeoCycleWorkflow(container as never).run({
      input: { ...input, actor },
    })
    return result as Claimed
  } catch (e) {
    throw asCeoError(e)
  }
}

const CODED_STATUSES = [400, 403, 404, 409, 423] as const

/**
 * The workflow engine rethrows a step's error without its class, so a coded
 * refusal (409 cycle_running, 403, 400) is rebuilt from its fields here;
 * anything else is passed on unchanged (a 500).
 */
export function asCeoError(e: unknown): unknown {
  if (e instanceof CommerceCeoError) return e
  const x = e as { code?: unknown; status?: unknown; message?: unknown } | null
  if (
    x &&
    typeof x.code === "string" &&
    /^[a-z][a-z0-9_]{0,63}$/.test(x.code) &&
    CODED_STATUSES.includes(x.status as (typeof CODED_STATUSES)[number])
  ) {
    return new CommerceCeoError(
      x.code,
      x.status as (typeof CODED_STATUSES)[number],
      typeof x.message === "string" ? x.message.slice(0, 300) : x.code
    )
  }
  return e
}
