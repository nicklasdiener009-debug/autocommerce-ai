import type {
  ExceptionKind,
  ExceptionSeverity,
  OpenExceptionInput,
} from "../../lib/ops/exception-port"
import type { ExceptionRequest } from "../../modules/supplier-order/service"
import type { OrderOpsDeps } from "./deps"

/**
 * Supplier-order sweep (AG-009-01 open item M5, AG-009-04 deliverable 3):
 * moves submissions whose lease expired in `claimed`/`sent` to uncertain
 * (never re-sent; the module's sweep locks rows with SKIP LOCKED, so two
 * sweeps never handle the same order), and retries exceptions that could
 * not be opened when the supplier flow ran (`pending_exception`). Both
 * bounded by `limit`. Uses only public supplier_order service methods.
 */

type PendingItem = {
  supplier_order_id: string
  store_id: string
  order_id: string
  exception: ExceptionRequest
}

/** The two methods the lead asked AG-009-01 to add (2026-12-11); optional until they land. */
type PendingExceptionApi = {
  listPendingExceptions(input: { limit: number }): Promise<PendingItem[]>
  clearPendingException(input: {
    supplier_order_id: string
    store_id: string
    kind: string
    reason_code: string
  }): Promise<unknown>
}

// Same severity, action and dedupe key as the supplier-order steps, so a
// retried exception dedupes with one the flow opened itself.
const SEVERITY: Partial<Record<ExceptionKind, ExceptionSeverity>> = {
  governance_denied: "medium",
  supplier_rejected: "high",
  supplier_submission_uncertain: "high",
  shipment_delayed: "medium",
  no_eligible_supplier: "medium",
}
const ACTION: Partial<Record<ExceptionKind, string>> = {
  governance_denied: "review_governance_decision",
  supplier_rejected: "choose_another_supplier_or_cancel",
  supplier_submission_uncertain: "confirm_with_supplier",
  shipment_delayed: "contact_supplier_or_carrier",
  no_eligible_supplier: "review_supplier_offers",
}

export function pendingExceptionInput(r: ExceptionRequest): OpenExceptionInput {
  return {
    kind: r.kind,
    severity: SEVERITY[r.kind] ?? "medium",
    store_id: r.store_id,
    order_id: r.order_id,
    subject_type: "supplier_order",
    subject_id: r.supplier_order_id,
    dedupe_key: `${r.kind}:${r.supplier_order_id}:${r.reason_code}`,
    reason_code: r.reason_code,
    evidence: {
      supplier_order_id: r.supplier_order_id,
      reason_code: r.reason_code,
    },
    responsible_role: "operations",
    recommended_action: ACTION[r.kind] ?? "review",
    retry_eligible: false,
    approval_required: false,
  }
}

export type SupplierSweepResult = {
  swept: number
  exceptions_opened: number
  exceptions_failed: number
  pending_exception_retry: "ok" | "unsupported"
}

export async function runSupplierOrderSweep(
  deps: Pick<OrderOpsDeps, "supplier" | "openException" | "log">,
  input: { limit?: number; emit?: (r: unknown) => Promise<void> } = {}
): Promise<SupplierSweepResult> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 500)
  const service = deps.supplier
    .service as unknown as Partial<PendingExceptionApi> &
    OrderOpsDeps["supplier"]["service"]
  const swept = await service.sweepExpiredSubmissions({ limit })
  // The module returns the uncertain events; the caller emits them after commit.
  await input.emit?.(swept)
  if (
    typeof service.listPendingExceptions !== "function" ||
    typeof service.clearPendingException !== "function"
  )
    return {
      swept: swept.swept.length,
      exceptions_opened: 0,
      exceptions_failed: 0,
      pending_exception_retry: "unsupported",
    }
  let opened = 0
  let failed = 0
  for (const item of await service.listPendingExceptions({ limit })) {
    const ex = {
      ...item.exception,
      supplier_order_id: item.supplier_order_id,
      store_id: item.store_id,
      order_id: item.order_id,
    }
    if (!(await deps.openException(pendingExceptionInput(ex)))) {
      failed++
      continue
    }
    await service.clearPendingException({
      supplier_order_id: item.supplier_order_id,
      store_id: item.store_id,
      kind: ex.kind,
      reason_code: ex.reason_code,
    })
    opened++
  }
  if (failed > 0)
    deps.log("warn", "supplier_sweep.exceptions_failed", { failed })
  return {
    swept: swept.swept.length,
    exceptions_opened: opened,
    exceptions_failed: failed,
    pending_exception_retry: "ok",
  }
}
