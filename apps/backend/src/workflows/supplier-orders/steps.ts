import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import type { AcEvent } from "../../lib/ops/events"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionKind,
  type ExceptionPort,
  type ExceptionSeverity,
} from "../../lib/ops/exception-port"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import type SupplierOrderModuleService from "../../modules/supplier-order/service"
import type { ExceptionRequest } from "../../modules/supplier-order/service"

/**
 * Shared steps of the supplier order workflows. They run in the Medusa app
 * container (routes, jobs), which can reach the event bus, the exception
 * port and governance; the supplier_order module cannot (contract 3).
 */
type Resolver = { resolve: (key: string) => unknown }

export const supplierOrders = (container: Resolver) =>
  container.resolve(SUPPLIER_ORDER_MODULE) as SupplierOrderModuleService

type Logger = { warn(msg: string): void }
const logger = (container: Resolver): Logger | null => {
  try {
    return container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return null
  }
}

/**
 * One structured line for a supplier order failure (observability.md section
 * 5): identifiers and short reason codes only, never a payload.
 */
export function logSupplierFailure(
  container: Resolver,
  event: string,
  fields: Record<string, unknown>
): void {
  logger(container)?.warn(formatLog("supplier_order", event, fields))
}

/**
 * Emits business events after the module's transaction committed. Events
 * are notifications, state is the truth (contract 2.4): a failed emit is
 * logged by type and id only, never retried here.
 */
export async function emitEvents(
  container: Resolver,
  events: readonly AcEvent[]
): Promise<void> {
  if (events.length === 0) return
  type Bus = { emit(m: { name: string; data: unknown }): Promise<unknown> }
  let bus: Bus | null
  try {
    bus = container.resolve(Modules.EVENT_BUS) as Bus
  } catch {
    bus = null
  }
  for (const e of events) {
    try {
      if (!bus) throw Object.assign(new Error(), { reason: "no_event_bus" })
      await bus.emit({ name: e.type, data: e })
    } catch {
      logger(container)?.warn(
        formatLog("supplier_order", "event.emit_failed", {
          event_type: e.type,
          event_id: e.event_id,
        })
      )
    }
  }
}

function isExceptionPort(v: unknown): v is ExceptionPort {
  return !!v && typeof (v as ExceptionPort).open === "function"
}

export function resolveExceptionPort(
  container: Resolver
): ExceptionPort | null {
  try {
    const v = container.resolve(EXCEPTION_PORT_KEY)
    return isExceptionPort(v) ? v : null
  } catch {
    return null
  }
}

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

/**
 * Opens the exceptions a module call asked for, through the ExceptionPort.
 * Fail closed: when no port is bound or it fails, the supplier order keeps a
 * `pending_exception` record and the failure is logged. Retrying that record
 * needs a sweep job, which is not part of this package (open issue for the
 * lead). An exception without a supplier order (order level) is only logged.
 */
export async function openExceptions(
  container: Resolver,
  requests: readonly ExceptionRequest[]
): Promise<void> {
  if (requests.length === 0) return
  const port = resolveExceptionPort(container)
  for (const r of requests) {
    try {
      if (!port)
        throw Object.assign(new Error("no_exception_port"), {
          reason: "no_exception_port",
        })
      await port.open({
        kind: r.kind,
        severity: SEVERITY[r.kind] ?? "medium",
        store_id: r.store_id,
        order_id: r.order_id,
        subject_type: r.supplier_order_id ? "supplier_order" : "order",
        subject_id: r.supplier_order_id || r.order_id,
        dedupe_key: `${r.kind}:${r.supplier_order_id || r.order_id}:${r.reason_code}`,
        reason_code: r.reason_code,
        evidence: {
          supplier_order_id: r.supplier_order_id || null,
          reason_code: r.reason_code,
        },
        responsible_role: "operations",
        recommended_action: ACTION[r.kind] ?? "review",
        retry_eligible: false,
        approval_required: false,
      })
    } catch (e) {
      const reason =
        (e as { reason?: string })?.reason ?? "exception_port_failed"
      logger(container)?.warn(
        formatLog("supplier_order", "exception.open_failed", {
          kind: r.kind,
          reason,
        })
      )
      if (r.supplier_order_id) {
        await supplierOrders(container).recordPendingException({
          supplier_order_id: r.supplier_order_id,
          store_id: r.store_id,
          exception: r,
          reason,
        })
      }
    }
  }
}

/** Emits and opens what a module error carried (changes committed before a refusal). */
export async function settle(
  container: Resolver,
  r:
    | { events?: readonly AcEvent[]; exceptions?: readonly ExceptionRequest[] }
    | unknown
): Promise<void> {
  const x = (r ?? {}) as {
    events?: readonly AcEvent[]
    exceptions?: readonly ExceptionRequest[]
  }
  await emitEvents(container, x.events ?? [])
  await openExceptions(container, x.exceptions ?? [])
}
