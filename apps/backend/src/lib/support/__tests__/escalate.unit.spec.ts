import fc from "fast-check"
import { escalate } from "../escalate"
import {
  ESCALATION_REASONS,
  SUPPORT_CATEGORIES,
  SUPPORT_SIGNALS,
} from "../types"

const base = {
  category: "order_status" as const,
  signals: [],
  identity_state: "none" as const,
  identity_failures: 0,
}

describe("escalate", () => {
  it("returns nothing for an ordinary case", () => {
    expect(escalate(base)).toEqual([])
    expect(escalate({ ...base, category: null })).toEqual([])
  })

  it("escalates after three failed identity checks, not before", () => {
    expect(
      escalate({ ...base, identity_state: "failed", identity_failures: 2 })
    ).toEqual([])
    expect(
      escalate({ ...base, identity_state: "failed", identity_failures: 3 })
    ).toEqual(["identity_uncertain"])
  })

  it.each([
    ["complaint", { category: "complaint" as const }],
    ["complaint", { signals: ["complaint" as const] }],
    ["safety", { signals: ["safety" as const] }],
    ["fraud", { category: "fraud_concern" as const }],
    ["fraud", { signals: ["fraud" as const] }],
    ["legal_threat", { signals: ["legal_threat" as const] }],
    ["chargeback", { signals: ["chargeback" as const] }],
    ["privacy_request", { category: "privacy_request" as const }],
    ["privacy_request", { signals: ["privacy" as const] }],
    ["conflicting_knowledge", { knowledge_conflicts: ["return_policy"] }],
    ["repeated_failure", { rejected_drafts: 2 }],
    ["repeated_failure", { repeated_template: true }],
  ])("%s", (reason, over) => {
    expect(escalate({ ...base, ...over })).toEqual([reason])
  })

  it("treats refunds above the store limit, or of unknown amount, as escalations", () => {
    expect(escalate({ ...base, category: "refund" })).toEqual([
      "refund_above_limit",
    ])
    expect(
      escalate({
        ...base,
        signals: ["refund_request"],
        refund_requested_minor: 1,
      })
    ).toEqual(["refund_above_limit"])
    expect(
      escalate({
        ...base,
        category: "refund",
        refund_requested_minor: 500,
        refund_limit_minor: 1000,
      })
    ).toEqual([])
    expect(
      escalate({
        ...base,
        category: "refund",
        refund_requested_minor: 1001,
        refund_limit_minor: 1000,
      })
    ).toEqual(["refund_above_limit"])
    expect(escalate({ ...base, rejected_drafts: 1 })).toEqual([])
  })

  it("always returns known reasons, unique, in the fixed order", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SUPPORT_CATEGORIES),
        fc.subarray([...SUPPORT_SIGNALS]),
        fc.nat(5),
        fc.nat(4),
        fc.boolean(),
        (category, signals, failures, rejected, repeated) => {
          const r = escalate({
            category,
            signals,
            identity_state: "failed",
            identity_failures: failures,
            rejected_drafts: rejected,
            repeated_template: repeated,
          })
          const idx = r.map((x) => ESCALATION_REASONS.indexOf(x))
          expect(idx.every((i) => i >= 0)).toBe(true)
          expect([...idx].sort((a, b) => a - b)).toEqual(idx)
          expect(new Set(r).size).toBe(r.length)
        }
      )
    )
  })
})
