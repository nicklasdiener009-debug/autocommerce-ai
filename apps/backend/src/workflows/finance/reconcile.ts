import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  StepResponse,
  WorkflowResponse,
  createStep,
  createWorkflow,
  transform,
} from "@medusajs/framework/workflows-sdk"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
} from "../../lib/ops/exception-port"
import {
  FINANCE_LEDGER_MODULE,
  RECON_MAX_ORDERS,
} from "../../modules/finance-ledger"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import { POST_PURCHASE_MODULE } from "../../modules/post-purchase"
import type FinanceLedgerModuleService from "../../modules/finance-ledger/service"
import type {
  DiscrepancyRow,
  ReconOrderFacts,
  RunRow,
} from "../../modules/finance-ledger/service"
import {
  collectReconInput,
  openDiscrepancyExceptions,
  type RefundReads,
  type ReconcileInput,
  type SupplierOrderReads,
} from "./logic"

/**
 * Reconciliation workflow `recon-v1` (commerce-operations.md 4.7). Three
 * steps in the app container: read Medusa payment facts (Query, read only),
 * store the run in the ledger module, open one exception per discrepancy
 * through ExceptionPort. No compensation: the run is an audit record, and a
 * repeated run reuses the open exceptions (dedupe key).
 */
/** The supplier_order module, or null when it is not registered (check not run). */
export function supplierOrderReads(container: {
  resolve: (key: string) => unknown
}): SupplierOrderReads | null {
  try {
    return container.resolve(SUPPLIER_ORDER_MODULE) as SupplierOrderReads
  } catch {
    return null
  }
}

/** The post_purchase module, or null when it is not registered (refs then reported). */
export function refundReads(container: {
  resolve: (key: string) => unknown
}): RefundReads | null {
  try {
    return container.resolve(POST_PURCHASE_MODULE) as RefundReads
  } catch {
    return null
  }
}

export const collectReconInputStep = createStep(
  "collect-recon-input",
  async (input: ReconcileInput, { container }) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const ledger = container.resolve<FinanceLedgerModuleService>(
      FINANCE_LEDGER_MODULE
    )
    const orders = await collectReconInput(
      query as never,
      ledger as never,
      input,
      RECON_MAX_ORDERS,
      supplierOrderReads(container),
      refundReads(container)
    )
    return new StepResponse(orders)
  }
)

export const storeReconciliationStep = createStep(
  "store-reconciliation",
  async (
    input: {
      request: ReconcileInput
      orders: ReconOrderFacts[]
      started_at: string
    },
    { container }
  ) => {
    const ledger = container.resolve<FinanceLedgerModuleService>(
      FINANCE_LEDGER_MODULE
    )
    const result = await ledger.runReconciliation({
      store_id: input.request.store_id,
      from: input.request.from,
      to: input.request.to,
      started_at: input.started_at,
      created_by: input.request.requested_by,
      orders: input.orders,
    })
    return new StepResponse(result)
  }
)

export const openDiscrepancyExceptionsStep = createStep(
  "open-discrepancy-exceptions",
  async (
    input: { run: RunRow; discrepancies: DiscrepancyRow[] },
    { container }
  ) => {
    const port = container.resolve<ExceptionPort>(EXCEPTION_PORT_KEY)
    return new StepResponse(
      await openDiscrepancyExceptions(port, input.run, input.discrepancies)
    )
  }
)

export const reconcileFinanceWorkflow = createWorkflow(
  "reconcile-finance",
  (input: ReconcileInput & { started_at: string }) => {
    const orders = collectReconInputStep(input)
    const stored = storeReconciliationStep(
      transform({ input, orders }, ({ input, orders }) => ({
        request: input,
        orders,
        started_at: input.started_at,
      }))
    )
    const exceptions = openDiscrepancyExceptionsStep(stored)
    return new WorkflowResponse(
      transform({ stored, exceptions }, ({ stored, exceptions }) => ({
        run: stored.run,
        discrepancies: stored.discrepancies,
        exceptions,
      }))
    )
  }
)

export default reconcileFinanceWorkflow
