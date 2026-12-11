import { CHECKS, type CheckId } from "../../checks"
import { validInputs } from "../../__fixtures__/inputs"
import type { CheckResult, CheckStatus } from "../../types"
import { evaluateRules, readiness } from "../index"

const commercial = (status: CheckStatus = "passed"): CheckResult[] =>
  (
    [
      "commercial.no_pending_alert",
      "commercial.margin",
      "commercial.no_promotion",
    ] as const
  ).map((id) => ({
    check_id: id,
    stage: CHECKS[id].stage,
    mandatory: true,
    status,
    evidence: "estimated",
    details: {},
    message: "hand-made",
  }))

const all = (): CheckResult[] => [
  ...evaluateRules(validInputs()),
  ...commercial(),
]
const withStatus = (id: CheckId, status: CheckStatus) =>
  all().map((r) => (r.check_id === id ? { ...r, status } : r))

describe("readiness", () => {
  it("returns the readiness result and the same run status", () => {
    const { result, status } = readiness(all())
    expect(result.check_id).toBe("readiness.all_mandatory")
    expect(result.stage).toBe(11)
    expect(result.mandatory).toBe(true)
    expect(result.status).toBe(status)
  })

  it("passes with warnings when entered costs and demo shipping warn", () => {
    expect(readiness(all()).status).toBe("passed_with_warnings")
  })

  it("is passed when nothing warns", () => {
    const results = all().map((r) =>
      r.status === "passed_with_warnings"
        ? { ...r, status: "passed" as const }
        : r
    )
    expect(readiness(results).status).toBe("passed")
  })

  it("an optional warning alone gives passed_with_warnings", () => {
    const results = all().map((r) =>
      r.status === "passed_with_warnings"
        ? { ...r, status: "passed" as const }
        : r
    )
    const warn = results.map((r) =>
      r.check_id === "supplier.health"
        ? { ...r, status: "passed_with_warnings" as const }
        : r
    )
    expect(readiness(warn).status).toBe("passed_with_warnings")
  })

  it.each([
    ["failed", "failed"],
    ["blocked", "blocked"],
    ["requires_owner_approval", "requires_owner_approval"],
  ] as const)("one %s mandatory check gives %s", (s, expected) => {
    const { status, result } = readiness(withStatus("market.prices", s))
    expect(status).toBe(expected)
    expect(result.details.not_passed).toEqual([
      { check_id: "market.prices", status: s },
    ])
  })

  it("follows the order failed, blocked, requires_owner_approval", () => {
    const mixed = all().map((r) => {
      if (r.check_id === "market.prices")
        return { ...r, status: "blocked" as const }
      if (r.check_id === "content.claims")
        return { ...r, status: "requires_owner_approval" as const }
      return r
    })
    expect(readiness(mixed).status).toBe("blocked")
    const withFailed = mixed.map((r) =>
      r.check_id === "identity.sku" ? { ...r, status: "failed" as const } : r
    )
    expect(readiness(withFailed).status).toBe("failed")
    const onlyApproval = mixed.map((r) =>
      r.check_id === "market.prices" ? { ...r, status: "passed" as const } : r
    )
    expect(readiness(onlyApproval).status).toBe("requires_owner_approval")
  })

  it("counts an absent check as blocked and names it", () => {
    const missing = all().filter((r) => r.check_id !== "commercial.margin")
    const { status, result } = readiness(missing)
    expect(status).toBe("blocked")
    expect(result.details.absent).toEqual(["commercial.margin"])
    expect(readiness([]).status).toBe("blocked")
    expect((readiness([]).result.details.absent as string[]).length).toBe(
      Object.keys(CHECKS).length - 1 // every check but readiness itself
    )
  })

  it("an absent optional check is blocked and named", () => {
    const missing = all().filter((r) => r.check_id !== "supplier.health")
    const { status, result } = readiness(missing)
    expect(status).toBe("blocked")
    expect(result.details.absent).toEqual(["supplier.health"])
  })

  it.each(["unknown", "ai_suggested"] as const)(
    "a mandatory pass on %s evidence is blocked and listed",
    (evidence) => {
      for (const s of ["passed", "passed_with_warnings"] as const) {
        const results = all().map((r) =>
          r.check_id === "market.prices" ? { ...r, status: s, evidence } : r
        )
        const { status, result } = readiness(results)
        expect(status).toBe("blocked")
        expect(result.details.weak_evidence).toEqual([
          { check_id: "market.prices", evidence },
        ])
        expect(result.details.not_passed).toEqual([
          { check_id: "market.prices", status: "blocked" },
        ])
      }
    }
  )

  it("an optional pass on unknown evidence is not held against the run", () => {
    const results = all().map((r) =>
      r.check_id === "supplier.health"
        ? { ...r, status: "passed" as const, evidence: "unknown" as const }
        : r
    )
    expect(readiness(results).status).toBe("passed_with_warnings")
  })

  it.each(["legal.safety", "legal.legal", "legal.ip"] as const)(
    "%s passes only on assumed evidence",
    (id) => {
      for (const evidence of [
        "verified",
        "supplier_reported",
        "estimated",
      ] as const) {
        const results = all().map((r) =>
          r.check_id === id ? { ...r, evidence } : r
        )
        const { status, result } = readiness(results)
        expect(status).toBe("blocked")
        expect(result.details.weak_evidence).toEqual([
          { check_id: id, evidence },
        ])
      }
      expect(readiness(all()).status).toBe("passed_with_warnings")
    }
  )

  it("a failed result on unknown evidence stays failed", () => {
    const results = all().map((r) =>
      r.check_id === "market.prices"
        ? { ...r, status: "failed" as const, evidence: "unknown" as const }
        : r
    )
    expect(readiness(results).status).toBe("failed")
  })

  it("does not hide duplicates, unknown results or an optional that is not pass or warn", () => {
    const extra = [
      ...all(),
      { ...all()[0], status: "failed" as const },
      { ...all()[0], check_id: "made.up" as CheckId },
      { ...all()[0], check_id: "readiness.all_mandatory" as CheckId },
    ]
    const { status, result } = readiness(extra)
    expect(status).toBe("failed")
    expect(result.details.duplicate_results).toEqual(["data.not_quarantined"])
    expect(result.details.ignored_results).toEqual([
      "made.up",
      "readiness.all_mandatory",
    ])
    const optBad = readiness(withStatus("supplier.health", "failed"))
    expect(optBad.status).toBe("blocked")
    expect(optBad.result.details.optional_with_invalid_status).toEqual([
      "supplier.health",
    ])
  })

  it("is independent of the order of results", () => {
    const a = readiness(all())
    const b = readiness([...all()].reverse())
    expect(b.status).toBe(a.status)
    expect(b.result.details).toEqual(a.result.details)
  })

  it("never reports a pass when a mandatory check is not passed", () => {
    for (const id of Object.keys(CHECKS) as CheckId[]) {
      if (!CHECKS[id].mandatory || id === "readiness.all_mandatory") continue
      for (const s of [
        "failed",
        "blocked",
        "requires_owner_approval",
      ] as const) {
        const { status, result } = readiness(withStatus(id, s))
        expect(["passed", "passed_with_warnings"]).not.toContain(status)
        expect(["passed", "passed_with_warnings"]).not.toContain(result.status)
      }
    }
  })
})
