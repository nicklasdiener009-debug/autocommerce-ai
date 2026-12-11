import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import type { AcEvent } from "../lib/ops/events"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
} from "../lib/ops/exception-port"

import { BUDGET_OVERRUN_EVENT } from "../modules/governance/service"

export { BUDGET_OVERRUN_EVENT }

/** Exceptions of global (store-less) budget accounts are filed under this store key. */
export const GLOBAL_STORE_KEY = "global"

type OverrunEvent = AcEvent<
  typeof BUDGET_OVERRUN_EVENT,
  { currency?: string; limit_minor?: number; spent_minor?: number }
>

/**
 * Opens one `budget_overrun` exception per overrun reservation
 * (commerce-operations.md 4.6 and 6.4). The governance module emits the event
 * after confirm commits; the reservation keeps `overrun_at`, so a lost event is
 * recoverable from GET /admin/ac/governance/reservations?overrun=true.
 */
export default async function governanceBudgetOverrun({
  event,
  container,
}: SubscriberArgs<OverrunEvent>) {
  const data = event.data
  const reservationId = data?.entity?.reservation_id
  if (typeof reservationId !== "string" || !reservationId) {
    return
  }
  const exceptions = container.resolve<ExceptionPort>(EXCEPTION_PORT_KEY)
  await exceptions.open({
    kind: "budget_overrun",
    severity: "high",
    store_id: data.store_id ?? GLOBAL_STORE_KEY,
    subject_type: "budget_reservation",
    subject_id: reservationId,
    dedupe_key: `budget_overrun:${reservationId}`,
    reason_code: "budget_overrun",
    evidence: {
      account_id: data.entity.account_id ?? null,
      currency: data.payload?.currency ?? null,
      limit_minor: data.payload?.limit_minor ?? null,
      spent_minor: data.payload?.spent_minor ?? null,
      correlation_id: data.correlation_id,
    },
    responsible_role: "owner",
    recommended_action: "review_budget_and_pause_spend",
    retry_eligible: false,
    approval_required: true,
  })
}

export const config: SubscriberConfig = {
  event: BUDGET_OVERRUN_EVENT,
  context: { subscriberId: "ac-governance-budget-overrun" },
}
