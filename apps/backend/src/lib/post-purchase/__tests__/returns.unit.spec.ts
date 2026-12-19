import {
  refundCoverage,
  DEFAULT_RETURN_POLICY,
  evaluateReturn,
  resolveReturnPolicy,
  returnPoliciesFromEnv,
  supplierSubmissionBlockers,
  type ReturnPolicy,
} from ".."

const policy = (over: Partial<ReturnPolicy> = {}): ReturnPolicy => ({
  ...DEFAULT_RETURN_POLICY,
  ...over,
})
const NOW = new Date("2026-12-11T12:00:00Z")
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000)

describe("return policy", () => {
  it("within window and accepted reason: recommend authorise, legal rights not decided", () => {
    expect(
      evaluateReturn(policy(), {
        delivered_at: daysAgo(3),
        now: NOW,
        reason_code: "damaged",
      })
    ).toEqual({
      within_policy: true,
      reasons: [],
      recommendation: "authorise",
      legal_rights: "not_decided_by_code",
      supplier_return_required: true,
    })
  })

  it("outside the window or an unaccepted reason: review, never reject", () => {
    const e = evaluateReturn(policy({ accepted_reasons: ["damaged"] }), {
      delivered_at: daysAgo(15),
      now: NOW,
      reason_code: "changed_mind",
    })
    expect(e.within_policy).toBe(false)
    expect(e.reasons).toEqual(["outside_window", "reason_not_accepted"])
    expect(e.recommendation).toBe("review")
    expect(e.legal_rights).toBe("not_decided_by_code")
  })

  it("window edge is inclusive; unknown delivery goes to review", () => {
    expect(
      evaluateReturn(policy(), {
        delivered_at: daysAgo(14),
        now: NOW,
        reason_code: "other",
      }).within_policy
    ).toBe(true)
    expect(
      evaluateReturn(policy(), {
        delivered_at: null,
        now: NOW,
        reason_code: "other",
      }).reasons
    ).toEqual(["delivery_unknown"])
  })

  it("resolves the most specific policy per store and market", () => {
    const p = (window_days: number) => policy({ window_days })
    const table = {
      "sc_a:nl": p(30),
      "sc_a:*": p(20),
      "*:de": p(10),
      "*:*": p(5),
    }
    expect(resolveReturnPolicy(table, "sc_a", "nl")).toMatchObject({
      source: "sc_a:nl",
    })
    expect(resolveReturnPolicy(table, "sc_a", "DE").source).toBe("sc_a:*")
    expect(resolveReturnPolicy(table, "sc_a", "NL").source).toBe("sc_a:nl")
    expect(resolveReturnPolicy(table, "sc_b", "DE").source).toBe("*:de")
    expect(resolveReturnPolicy(table, "sc_b", null).source).toBe("*:*")
    expect(resolveReturnPolicy({}, "sc_b", "NL")).toEqual({
      policy: DEFAULT_RETURN_POLICY,
      source: "default",
    })
  })

  it("reads policies from the environment and refuses invalid ones loudly", () => {
    expect(returnPoliciesFromEnv({})).toEqual({})
    expect(
      returnPoliciesFromEnv({ POST_PURCHASE_RETURN_POLICIES: " " })
    ).toEqual({})
    const ok = { "sc_a:nl": policy({ window_days: 30 }) }
    expect(
      returnPoliciesFromEnv({
        POST_PURCHASE_RETURN_POLICIES: JSON.stringify(ok),
      })
    ).toEqual(ok)
    for (const bad of [
      "{",
      JSON.stringify({ "bad key": ok["sc_a:nl"] }),
      JSON.stringify({ "sc_a:NL": ok["sc_a:nl"] }),
      JSON.stringify({ "*:*": { window_days: -1 } }),
    ]) {
      expect(() =>
        returnPoliciesFromEnv({ POST_PURCHASE_RETURN_POLICIES: bad })
      ).toThrow(
        expect.objectContaining({ code: "return_policy_invalid", status: 409 })
      )
    }
  })
})

describe("supplier submission gate", () => {
  it("blocks an order held in risk_review", () => {
    expect(
      supplierSubmissionBlockers({
        order_status: "pending",
        has_pending_refund: false,
        risk_review_open: true,
      })
    ).toEqual(["risk_review"])
  })

  it("blocks an order whose order_ops has a cancellation open (B106-03)", () => {
    expect(
      supplierSubmissionBlockers({
        order_status: "pending",
        has_pending_refund: false,
        cancellation_open: true,
      })
    ).toEqual(["cancellation_requested"])
    expect(
      supplierSubmissionBlockers({
        order_status: "pending",
        has_pending_refund: false,
        cancellation_open: false,
      })
    ).toEqual([])
  })

  it("blocks cancelled orders, unknown status and pending refunds", () => {
    expect(
      supplierSubmissionBlockers({
        order_status: "pending",
        has_pending_refund: false,
      })
    ).toEqual([])
    expect(
      supplierSubmissionBlockers({
        order_status: "canceled",
        has_pending_refund: false,
      })
    ).toEqual(["order_cancelled"])
    expect(
      supplierSubmissionBlockers({
        order_status: "cancelled",
        has_pending_refund: false,
      })
    ).toEqual(["order_cancelled"])
    expect(
      supplierSubmissionBlockers({
        order_status: "pending",
        order_canceled_at: "2026-12-11T00:00:00Z",
        has_pending_refund: true,
      })
    ).toEqual(["order_cancelled", "refund_pending"])
    expect(
      supplierSubmissionBlockers({
        order_status: null,
        has_pending_refund: false,
      })
    ).toEqual(["order_status_unknown"])
    expect(
      supplierSubmissionBlockers({ order_status: "", has_pending_refund: true })
    ).toEqual(["order_status_unknown", "refund_pending"])
    // B185-03: a succeeded refund of ours is money already back with the customer.
    expect(
      supplierSubmissionBlockers({
        order_status: "pending",
        has_pending_refund: false,
        has_settled_refund: true,
      })
    ).toEqual(["refund_settled"])
  })
})

describe("IR-263 refundCoverage", () => {
  const lines = [{ order_line_id: "l1", quantity: 1, total_minor: 1_000 }]
  const sl = [{ order_line_id: "l1", quantity: 1 }]
  const r = (over: Record<string, unknown> = {}) =>
    ({
      amount_minor: 100,
      reason_code: "other",
      return_lines: null,
      ...over,
    }) as any

  it("no refund is clear", () => {
    expect(
      refundCoverage({
        captured_minor: 1_000,
        refunds: [],
        supplier_lines: sl,
        order_lines: lines,
      }).verdict
    ).toBe("clear")
  })

  it("unreadable captured amount, malformed amounts or links hold for review", () => {
    const base = { supplier_lines: sl, order_lines: lines }
    expect(
      refundCoverage({ ...base, captured_minor: null, refunds: [r()] }).verdict
    ).toBe("review")
    expect(
      refundCoverage({
        ...base,
        captured_minor: 1_000,
        refunds: [r({ amount_minor: 1.5 })],
      }).verdict
    ).toBe("review")
    expect(
      refundCoverage({
        ...base,
        captured_minor: 1_000,
        refunds: [r({ return_lines: "unreadable" })],
      }).verdict
    ).toBe("review")
    expect(
      refundCoverage({
        ...base,
        captured_minor: 1_000,
        refunds: [r({ return_lines: [{ order_line_id: "l1", quantity: 0 }] })],
      }).verdict
    ).toBe("review")
  })

  it("a supplier line missing from the order holds for review only when a refund could reach it", () => {
    const other = [{ order_line_id: "lx", quantity: 1 }]
    expect(
      refundCoverage({
        captured_minor: 5_000,
        refunds: [r()],
        supplier_lines: other,
        order_lines: lines,
      }).verdict
    ).toBe("review")
    expect(
      refundCoverage({
        captured_minor: 5_000,
        refunds: [r({ reason_code: "goodwill" })],
        supplier_lines: other,
        order_lines: lines,
      }).verdict
    ).toBe("clear")
  })

  it("a refund just below the line total is clear, at the line total it is review", () => {
    const run = (amount_minor: number) =>
      refundCoverage({
        captured_minor: 5_000,
        refunds: [r({ amount_minor })],
        supplier_lines: sl,
        order_lines: lines,
      }).verdict
    expect(run(999)).toBe("clear")
    expect(run(1_000)).toBe("review")
  })
})
