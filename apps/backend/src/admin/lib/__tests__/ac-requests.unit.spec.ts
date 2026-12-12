import { existsSync } from "fs"
import { join } from "path"
import type { AcRequest } from "../ac-api"
import { WAVE2_AREAS } from "../ac-capability"
import * as R from "../ac-requests"
import { actions, pauseTargetError, queryKey, reads } from "../ac-requests"
// Backend schemas and lists: the control centre must send exactly what the
// wave 1 routes accept (no fake controls, contract 2.1 and 12).
import {
  decisionBody,
  listQuery as exceptionsListQuery,
} from "../../../api/admin/ac/exceptions/shared"
import {
  entriesQuery,
  exportQuery,
  reconciliationBody,
  storeQuery as financeStoreQuery,
} from "../../../api/admin/ac/finance/shared"
import {
  orderRefundBody,
  reportBody,
} from "../../../api/admin/ac/measurement/shared"
import {
  alertsQuery as pricingAlertsQuery,
  applyBody as pricingApplyBody,
  historyQuery as pricingHistoryQuery,
  observationsQuery as pricingProfilesQuery,
  proposalsQuery as pricingProposalsQuery,
  storeBody as pricingStoreBody,
} from "../../../api/admin/ac/pricing/shared"
import { SOURCE_NOTE_CODES } from "../../../modules/commerce-analytics"
import { MARKETS } from "../../../lib/validation/types"
import {
  approvalsQuery,
  auditQuery,
  budgetsQuery,
  decideBody,
  pausesQuery,
  reservationsQuery,
  resolveBody,
  scopeQuery,
} from "../../../api/admin/ac/governance/shared"
import {
  listQuery as supplierListQuery,
  storeBody as supplierStoreBody,
  storeQuery as supplierStoreQuery,
} from "../../../api/admin/ac/supplier-orders/shared"
import {
  casesQuery,
  emptyBody,
  manualDraftBody,
  queueQuery,
  rejectBody,
  STORE_HEADER,
} from "../../../api/admin/ac/support/shared"
import {
  cancelDecisionBody,
  listQuery as orderOpsListQuery,
  storeBody as orderOpsStoreBody,
  storeQuery as orderOpsStoreQuery,
} from "../../../api/admin/ac/order-ops/shared"
import {
  returnDecideBody,
  returnListQuery,
} from "../../../api/admin/ac/post-purchase/shared"
import { ACTION_CATEGORIES } from "../../../lib/governance/catalogue"
import { PAUSE_SCOPES } from "../../../lib/governance/policy"
import {
  CASE_STATUSES,
  DRAFT_REJECT_REASONS,
  ESCALATION_REASONS,
  SUPPORT_SIGNALS,
} from "../../../lib/support/types"
import {
  emptyBody as privacyEmptyBody,
  listQuery as privacyListQuery,
  rejectBody as privacyRejectBody,
} from "../../../api/admin/ac/privacy-requests/shared"
import {
  ORDER_OPS_STATUSES,
  SUPPLIER_ORDER_STATUSES,
} from "../../../lib/order-ops/states"
import {
  PRIVACY_STATUSES,
  REJECT_REASONS as PRIVACY_REJECT_REASONS_BACKEND,
} from "../../../modules/privacy-request/rules"
import {
  EXCEPTION_SEVERITIES,
  EXCEPTION_STATUSES,
  NOTE_CODES,
} from "../../../modules/ops-exception/rules"
import { DECIDE_REASONS, pauseInput } from "../../../modules/governance/rules"

type Schema = {
  safeParse: (v: unknown) => { success: boolean; error?: unknown }
}

/** What Express hands the route: every query value as a string. */
const asQuery = (req: AcRequest) => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.query ?? {}))
    if (v !== undefined && v !== null && v !== "") out[k] = String(v)
  return out
}
const accepts = (schema: Schema, v: unknown) => {
  const r = schema.safeParse(v)
  if (!r.success)
    throw new Error(`rejected: ${JSON.stringify(v)} ${JSON.stringify(r.error)}`)
}

/** Maps a request path to the route file that serves it. */
function routeFileExists(path: string): boolean {
  const api = join(__dirname, "../../../api")
  const parts = path.split("/").filter(Boolean)
  const walk = (dir: string, i: number): boolean => {
    if (i === parts.length) return existsSync(join(dir, "route.ts"))
    if (existsSync(join(dir, parts[i])) && walk(join(dir, parts[i]), i + 1))
      return true
    for (const dyn of ["[id]", "[message_id]", "[shipment_id]", "[order_id]"]) {
      if (existsSync(join(dir, dyn)) && walk(join(dir, dyn), i + 1)) return true
    }
    return false
  }
  return walk(api, 0)
}

const S = "sc_01TEST"
const ID = "obj_01TEST"

describe("control centre requests match the wave 1 routes", () => {
  it("uses the backend's own lists", () => {
    expect(R.NOTE_CODES).toEqual(NOTE_CODES)
    expect(R.EXCEPTION_STATUSES).toEqual(EXCEPTION_STATUSES)
    expect(R.EXCEPTION_SEVERITIES).toEqual(EXCEPTION_SEVERITIES)
    expect(R.SUPPLIER_ORDER_STATUSES).toEqual(SUPPLIER_ORDER_STATUSES)
    expect(R.CASE_STATUSES).toEqual(CASE_STATUSES)
    expect(R.DRAFT_REJECT_REASONS).toEqual(DRAFT_REJECT_REASONS)
    expect(R.ACTION_CATEGORIES).toEqual(ACTION_CATEGORIES)
    for (const s of R.PAUSE_SCOPES) expect(PAUSE_SCOPES).toContain(s)
    expect(R.ORDER_OPS_STATUS_FILTERS).toEqual(ORDER_OPS_STATUSES)
    expect(R.PRIVACY_STATUS_FILTERS).toEqual(PRIVACY_STATUSES)
    expect(R.PRIVACY_REJECT_REASONS).toEqual(PRIVACY_REJECT_REASONS_BACKEND)
    expect(R.STORE_HEADER).toBe(STORE_HEADER)
    expect(R.DECIDE_REASONS).toEqual(DECIDE_REASONS)
  })

  it("every read targets an existing route with a query the route accepts", () => {
    const cases: [AcRequest, Schema][] = [
      [
        reads.exceptions(S, {
          status: "open",
          severity: "critical",
          limit: 100,
        }),
        exceptionsListQuery,
      ],
      [reads.exceptions(S), exceptionsListQuery],
      [reads.approvals(S, { decision: "pending", limit: 100 }), approvalsQuery],
      [reads.approvals(R.GLOBAL_SCOPE), approvalsQuery],
      [reads.budgets(S, { mode: "real" }), budgetsQuery],
      [reads.budgets(R.GLOBAL_SCOPE), budgetsQuery],
      [
        reads.reservations(S, { state: "uncertain", overrun: true }),
        reservationsQuery,
      ],
      [reads.reservations(S, { overrun: false }), reservationsQuery],
      [
        reads.audit(S, {
          actor_id: ID,
          action: "x",
          from: "2026-12-01T00:00:00.000Z",
          limit: 10,
        }),
        auditQuery,
      ],
      [reads.audit(R.GLOBAL_SCOPE), auditQuery],
      [reads.pauses(), pausesQuery],
      [reads.pauses(true), pausesQuery],
      [
        reads.supplierOrders(S, { status: "submission_uncertain", limit: 1 }),
        supplierListQuery,
      ],
      [reads.supplierOrder(S, ID), supplierStoreQuery],
      [
        reads.ledgerEntries(S, {
          kind: "supplier_cost",
          status: "confirmed",
          from: "2026-12-01T00:00:00.000Z",
          to: "2026-12-12T00:00:00.000Z",
        }),
        entriesQuery,
      ],
      [
        reads.ledgerCsv(S, {
          from: "2026-12-01T00:00:00.000Z",
          to: "2026-12-12T00:00:00.000Z",
        }),
        exportQuery,
      ],
      [reads.ledgerCsv(S), exportQuery],
      [reads.reconciliationRun(S, ID), financeStoreQuery],
      [reads.supportCases(S, { status: "escalated", limit: 1 }), casesQuery],
      [reads.returns(S, { status: "requested", limit: 100 }), returnListQuery],
      ...R.RETURN_STATUS_FILTERS.map(
        (st) =>
          [reads.returns(S, { status: st }), returnListQuery] as [
            AcRequest,
            Schema,
          ]
      ),
      [reads.cancelRequests(S), orderOpsListQuery],
      [reads.orderOps(S), orderOpsListQuery],
      ...R.ORDER_OPS_STATUS_FILTERS.map(
        (st) =>
          [reads.orderOps(S, { status: st, limit: 100 }), orderOpsListQuery] as [
            AcRequest,
            Schema,
          ]
      ),
      [reads.orderOpsStatus(S), orderOpsStoreQuery],
      [reads.privacyRequests(S), privacyListQuery],
      ...R.PRIVACY_STATUS_FILTERS.map(
        (st) =>
          [reads.privacyRequests(S, { status: st, overdue: true }), privacyListQuery] as [
            AcRequest,
            Schema,
          ]
      ),
      [reads.supportQueue(S, { reason: "safety", limit: 50 }), queueQuery],
      [reads.supportQueue(S), queueQuery],
      [
        reads.pricingProposals(S, { status: "proposed", limit: 100 }),
        pricingProposalsQuery,
      ],
      [reads.pricingProposals(S), pricingProposalsQuery],
      [reads.pricingHistory(S, { limit: 100 }), pricingHistoryQuery],
      [
        reads.pricingAlerts(S, { status: "open", limit: 100 }),
        pricingAlertsQuery,
      ],
      [reads.pricingCostProfiles(S, 20), pricingProfilesQuery],
    ]
    for (const [req, schema] of cases) {
      expect(req.method).toBe("GET")
      expect(routeFileExists(req.path)).toBe(true)
      accepts(schema, asQuery(req))
    }
    expect(routeFileExists(reads.supportCase(S, ID).path)).toBe(true)
    expect(reads.supportCase(S, ID).headers).toEqual({ [STORE_HEADER]: S })
    expect(reads.supportCases(S).headers).toEqual({ [STORE_HEADER]: S })
    expect(reads.salesChannels().path).toBe("/admin/sales-channels")
  })

  it("every control is a POST to an existing route with a body the route accepts", () => {
    const cases: [AcRequest, Schema][] = [
      [actions.acknowledgeException(S, ID), decisionBody],
      [actions.noteException(S, ID, "waiting_on_supplier"), decisionBody],
      [actions.resolveException(S, ID, "fixed_upstream"), decisionBody],
      [actions.dismissException(S, ID, "duplicate"), decisionBody],
      ...R.APPROVAL_DECISIONS.flatMap((d) =>
        R.DECIDE_REASONS[d].map(
          (r) =>
            [actions.decideActionApproval(S, ID, d, r), decideBody] as [
              AcRequest,
              Schema,
            ]
        )
      ),
      [
        actions.decideActionApproval(
          R.GLOBAL_SCOPE,
          ID,
          "rejected",
          "risk_too_high"
        ),
        decideBody,
      ],
      [actions.resolveReservation(S, ID, "confirmed"), resolveBody],
      [actions.resolveReservation(R.GLOBAL_SCOPE, ID, "released"), resolveBody],
      [actions.resolveReservation(S, ID, "confirmed", 1234), resolveBody],
      [actions.reconcileSupplierOrder(S, ID), supplierStoreBody],
      [
        actions.runReconciliation(
          S,
          "2026-12-01T00:00:00.000Z",
          "2026-12-12T00:00:00.000Z"
        ),
        reconciliationBody,
      ],
      [actions.generateReport(S, "nl", "2026-12-01", "2026-12-12"), reportBody],
      [actions.generateReport(S, "de", "2026-12-12", "2026-12-12"), reportBody],
      [
        actions.refundSplit(S, ID, "250", "invoice", "refund:no-precondition"),
        orderRefundBody,
      ],
      ...SOURCE_NOTE_CODES.map(
        (c) =>
          [
            actions.refundSplit(S, ID, "250", c, "refund:abc-123", "0"),
            orderRefundBody,
          ] as [AcRequest, Schema]
      ),
      ...R.RETURN_DECISIONS.flatMap((d) =>
        R.RETURN_DECISION_REASONS[d].map(
          (r) =>
            [actions.decideReturn(S, ID, d, r), returnDecideBody] as [
              AcRequest,
              Schema,
            ]
        )
      ),
      [
        actions.decideReturn(S, ID, "authorise", "within_policy", "apr_1"),
        returnDecideBody,
      ],
      [
        actions.decideCancel(S, ID, "approve", "customer_request", "apr_1"),
        cancelDecisionBody,
      ],
      ...R.CANCEL_DECISIONS.flatMap((d) =>
        R.CANCEL_DECISION_REASONS[d].map(
          (r) =>
            [actions.decideCancel(S, ID, d, r), cancelDecisionBody] as [
              AcRequest,
              Schema,
            ]
        )
      ),
      [actions.advanceOrder(S, ID), orderOpsStoreBody],
      [actions.resumeOrder(S, ID), orderOpsStoreBody],
      [actions.startPrivacyRequest(S, ID), privacyEmptyBody],
      ...R.PRIVACY_REJECT_REASONS.map(
        (r) =>
          [actions.rejectPrivacyRequest(S, ID, r), privacyRejectBody] as [
            AcRequest,
            Schema,
          ]
      ),
      [actions.approveDraft(S, ID, "msg_1"), emptyBody],
      [actions.generateDraft(S, ID), emptyBody],
      [actions.resolveCase(S, ID), emptyBody],
      [actions.closeCase(S, ID), emptyBody],
      [actions.manualDraft(S, ID, "Hello"), manualDraftBody],
      [actions.manualDraft(S, ID, "Hello", true), manualDraftBody],
      [actions.rejectDraft(S, ID, "msg_1", "wrong_tone"), rejectBody],
      [actions.applyPriceProposal(S, ID), pricingApplyBody],
      [actions.applyPriceProposal(S, ID, "appr_01"), pricingApplyBody],
      [actions.rejectPriceProposal(S, ID), pricingStoreBody],
      [actions.rollbackPrice(S, ID), pricingStoreBody],
      [actions.acknowledgePriceAlert(S, ID), pricingStoreBody],
    ]
    for (const [req, schema] of cases) {
      expect(req.method).toBe("POST")
      expect(routeFileExists(req.path)).toBe(true)
      accepts(schema, req.body)
    }
    expect(actions.approveDraft(S, ID, "m").headers).toEqual({
      [STORE_HEADER]: S,
    })
    expect(actions.acknowledgeException(S, ID).body).toEqual({
      store_id: S,
      note_code: "investigated",
    })
  })

  it("support lists match the backend's", () => {
    expect([...R.ESCALATION_REASONS]).toEqual([...ESCALATION_REASONS])
    for (const s of R.INJECTION_SIGNALS)
      expect(SUPPORT_SIGNALS as readonly string[]).toContain(s)
  })

  it("the measurement lists match the backend's", () => {
    expect([...R.MEASUREMENT_NOTE_CODES]).toEqual([...SOURCE_NOTE_CODES])
    expect([...R.MEASUREMENT_MARKETS]).toEqual([...MARKETS])
  })

  it("pause switches send what governance accepts, and the target rule matches", () => {
    const switches: [R.PauseScope, string | null][] = [
      ["global", null],
      ["store", S],
      ["action_category", "restricted"],
      ["action_category", "read"],
      ["supplier_orders", null],
      ["advertising", null],
      ["price_changes", null],
      ["publication", null],
      ["customer_messages", null],
    ]
    for (const [scope, target] of switches) {
      expect(pauseTargetError(scope, target)).toBeNull()
      const set = actions.setPause(scope, target, "owner_stop")
      const lift = actions.liftPause(scope, target, "owner_resume")
      expect(routeFileExists(set.path)).toBe(true)
      expect(routeFileExists(lift.path)).toBe(true)
      accepts(pauseInput, set.body)
      accepts(pauseInput, lift.body)
    }
    for (const [scope, target] of [
      ["store", null],
      ["action_category", "bogus"],
      ["global", "x"],
      ["store", "../x"],
    ] as [R.PauseScope, string | null][]) {
      expect(pauseTargetError(scope, target)).not.toBeNull()
      expect(
        pauseInput.safeParse(actions.setPause(scope, target, "x").body).success
      ).toBe(false)
    }
  })

  it("reason codes follow the governance CODE rule", () => {
    expect(R.isReasonCode("owner_reviewed")).toBe(true)
    for (const bad of ["", "Owner", "1abc", "a b", "a-b", "x".repeat(65)]) {
      expect(R.isReasonCode(bad)).toBe(false)
      expect(
        decideBody.safeParse({ decision: "approved", reason_code: bad }).success
      ).toBe(false)
    }
  })

  it("scope queries accept global for governance", () => {
    accepts(scopeQuery, { store_id: R.GLOBAL_SCOPE })
  })

  it("refuses unsafe ids in paths", () => {
    expect(() =>
      actions.resolveException(S, "../../auth", "investigated")
    ).toThrow()
    expect(() => reads.supportCase(S, "a/b")).toThrow()
    expect(() => actions.applyPriceProposal(S, "../x")).toThrow()
    expect(() => actions.rollbackPrice(S, "a/b")).toThrow()
    expect(() => actions.acknowledgePriceAlert(S, "a/b")).toThrow()
  })

  it("query keys separate store scopes and headers", () => {
    expect(queryKey(reads.supportCases("a"))).not.toEqual(
      queryKey(reads.supportCases("b"))
    )
    expect(queryKey(reads.pauses())[0]).toBe("ac")
    expect(queryKey({ method: "GET", path: "/admin/ac/x" })).toEqual([
      "ac",
      "GET",
      "/admin/ac/x",
      {},
      {},
    ])
  })

  it("wave 2 probes are GET reads under their own area (not wave 1 routes)", () => {
    for (const a of WAVE2_AREAS) {
      expect(a.probe).toMatch(
        /^\/admin\/ac\/(post-purchase|order-ops|pricing|marketing|store-registry|commerce-ceo)(\/|$)/
      )
    }
  })
})
