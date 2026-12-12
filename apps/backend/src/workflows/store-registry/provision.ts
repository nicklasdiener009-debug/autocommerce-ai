import {
  StepResponse,
  WorkflowResponse,
  createStep,
  createWorkflow,
} from "@medusajs/framework/workflows-sdk"
import type { ProvisionPlan, ProvisionSpec } from "../../lib/store-registry"
import type { RegistryActor } from "../../modules/store-registry/service"
import {
  assertPlanValid,
  ensureMedusaStore,
  previewProvisioning,
  registry,
} from "./logic"

/**
 * Store provisioning (commerce-operations.md 9.2): spec → preview →
 * validation → Medusa side through store_launch → registry entry in
 * `draft` or `staging`. `active` is never reached here (`store.activate`).
 *
 * No compensation: every step is idempotent and resumable (store_launch
 * looks each Medusa record up before creating it; the registry entry is
 * unique per store), so a run that stopped half way is completed by running
 * the same spec again, never duplicated.
 */
export type ProvisionInput = { spec: unknown; actor: RegistryActor }

export const planProvisioningStep = createStep(
  "plan-provisioning",
  async (input: ProvisionInput, { container }) => {
    const { spec, plan } = await previewProvisioning(container, input.spec)
    assertPlanValid(plan)
    return new StepResponse({ spec, plan })
  }
)

export const ensureMedusaStoreStep = createStep(
  "ensure-medusa-store",
  async (input: { spec: ProvisionSpec }, { container }) => {
    const profile = await ensureMedusaStore(container, input.spec)
    return new StepResponse(profile)
  }
)

export const createRegistryEntryStep = createStep(
  "create-registry-entry",
  async (
    input: {
      store_id: string
      sales_channel_id: string
      spec: ProvisionSpec
      actor: RegistryActor
    },
    { container }
  ) => {
    const r = await registry(container).createEntry(input)
    return new StepResponse(r)
  }
)

export const provisionStoreWorkflow = createWorkflow(
  "provision-store",
  (input: ProvisionInput) => {
    const planned = planProvisioningStep(input)
    const profile = ensureMedusaStoreStep({ spec: planned.spec } as any)
    const entry = createRegistryEntryStep({
      store_id: (profile as any).id,
      sales_channel_id: (profile as any).sales_channel_id,
      spec: planned.spec,
      actor: input.actor,
    } as any)
    return new WorkflowResponse({
      plan: planned.plan as unknown as ProvisionPlan,
      profile,
      entry,
    })
  }
)
