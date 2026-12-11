import { CHECKS, type CheckId } from "../../../lib/validation/checks"
import type { CheckResult } from "../../../lib/validation/types"
import { ProductValidationError } from "../errors"
import {
  checkAttestation,
  checkCostInput,
  checkCostValue,
  checkFinishInput,
  checkRuleVersion,
  effectiveStatus,
  requireCode,
  requireId,
  requireJsonObject,
  requireText,
} from "../rules"

const result = (check_id: CheckId, over: Partial<CheckResult> = {}) =>
  ({
    check_id,
    stage: CHECKS[check_id].stage,
    mandatory: CHECKS[check_id].mandatory,
    status: "passed",
    evidence: "verified",
    details: {},
    message: "ok",
    ...over,
  }) as CheckResult

/** A complete ValidationDependencies; a passing run must store all of it. */
const deps = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  rule_version: "validation-v1",
  link_content_hash: "lch",
  catalogue_hash: "cat",
  price_hash: "price",
  cost_inputs_hash: "ci",
  attestations_hash: "att",
  setup_hash: "s",
  supplier_active: true,
  quarantined: false,
  research_disqualified: false,
  cost_threshold_bp: 500,
  sellable: { v1: true },
  costs: { v1: { currency: "EUR", amount_minor: "100", includes_vat: false } },
  ...over,
})

const full = (over: Partial<Record<CheckId, Partial<CheckResult>>> = {}) =>
  (Object.keys(CHECKS) as CheckId[]).map((id) =>
    // Stage 9 passes only on an admin attestation, which is `assumed`.
    result(id, {
      ...(CHECKS[id].stage === 9 ? { evidence: "assumed" } : {}),
      ...over[id],
    })
  )

const finish = (over: Record<string, unknown> = {}) =>
  ({
    status: "passed",
    input_hash: "h1",
    dependencies: deps(),
    results: full(),
    ...over,
  }) as never

function codeOf(fn: () => unknown) {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(ProductValidationError)
    const err = e as ProductValidationError
    return [err.code, err.status]
  }
  throw new Error("did not throw")
}

describe("product validation input checks", () => {
  describe("effectiveStatus", () => {
    it("reads an expired run as expired, otherwise the stored status", () => {
      expect(
        effectiveStatus({ status: "passed", expired_at: new Date() })
      ).toBe("expired")
      expect(effectiveStatus({ status: "blocked", expired_at: null })).toBe(
        "blocked"
      )
      expect(effectiveStatus({ status: "pending", expired_at: null })).toBe(
        "pending"
      )
    })
  })

  describe("primitives", () => {
    it("accepts IDs, codes and text, rejects the rest with 400", () => {
      expect(requireId("link_01-A", "x")).toBe("link_01-A")
      expect(requireCode("no_ip_risk", "x")).toBe("no_ip_risk")
      expect(requireText("a", "x")).toBe("a")
      for (const f of [
        () => requireId("a b", "x"),
        () => requireId("", "x"),
        () => requireId(5, "x"),
        () => requireCode("Has Caps", "x"),
        () => requireText("", "x"),
        () => requireText("a".repeat(257), "x"),
        () => requireJsonObject([], "x"),
        () => requireJsonObject(null, "x"),
      ])
        expect(codeOf(f)).toEqual(["invalid_request", 400])
    })
    it("rejects a value JSON cannot hold", () => {
      const cyclic: Record<string, unknown> = {}
      cyclic.self = cyclic
      expect(codeOf(() => requireJsonObject(cyclic, "x"))).toEqual([
        "invalid_request",
        400,
      ])
    })
  })

  describe("cost values and inputs", () => {
    it("accepts non-negative integer strings of at most 12 digits", () => {
      for (const v of ["0", "7", "495", "999999999999"])
        expect(checkCostValue("shipping_cost_minor", v)).toBe(v)
    })
    it.each([
      "",
      "-1",
      "1.5",
      "1e3",
      " 1",
      "007",
      "1000000000000",
      "abc",
      12,
      null,
      undefined,
    ])("rejects %p", (v) => {
      expect(codeOf(() => checkCostValue("shipping_cost_minor", v))).toEqual([
        "invalid_request",
        400,
      ])
    })
    it("limits payment_fee_bp to 10000", () => {
      expect(checkCostValue("payment_fee_bp", "10000")).toBe("10000")
      expect(codeOf(() => checkCostValue("payment_fee_bp", "10001"))[1]).toBe(
        400
      )
      expect(checkCostValue("payment_fee_fixed_minor", "10001")).toBe("10001")
    })
    it("needs a link for shipping and forbids one on fees", () => {
      const ok = {
        market: "nl",
        kind: "shipping_cost_minor",
        value: "495",
        entered_by: "user_1",
      } as const
      expect(checkCostInput({ ...ok, link_id: "l1" }).link_id).toBe("l1")
      expect(codeOf(() => checkCostInput({ ...ok, link_id: null }))[1]).toBe(
        400
      )
      expect(codeOf(() => checkCostInput({ ...ok }))[1]).toBe(400)
      const fee = { ...ok, kind: "payment_fee_bp", value: "150" } as const
      expect(checkCostInput(fee).link_id).toBeNull()
      expect(codeOf(() => checkCostInput({ ...fee, link_id: "l1" }))[1]).toBe(
        400
      )
      expect(
        codeOf(() => checkCostInput({ ...fee, market: "fr" as never }))[1]
      ).toBe(400)
      expect(
        codeOf(() => checkCostInput({ ...fee, kind: "x" as never }))[1]
      ).toBe(400)
    })
  })

  describe("attestations", () => {
    const ok = {
      link_id: "l1",
      kind: "safety",
      decision: "confirmed",
      reason_code: "reviewed_ok",
      catalogue_hash: "abc",
      decided_by: "user_1",
    }
    it("accepts a valid attestation and rejects bad fields", () => {
      expect(checkAttestation(ok).kind).toBe("safety")
      for (const bad of [
        { kind: "tax" },
        { decision: "maybe" },
        { reason_code: "Because I Said So" },
        { catalogue_hash: "" },
        { decided_by: "a b" },
        { link_id: "" },
      ])
        expect(codeOf(() => checkAttestation({ ...ok, ...bad }))[1]).toBe(400)
    })
  })

  describe("finish input", () => {
    it("accepts a finished status with known, unique checks", () => {
      const v = checkFinishInput(
        finish({
          status: "failed",
          results: [result("data.not_quarantined"), result("supplier.active")],
        })
      )
      expect(v.results.map((r) => r.check_id)).toEqual([
        "data.not_quarantined",
        "supplier.active",
      ])
    })
    it("accepts the full passing catalogue and a partial failed run", () => {
      expect(checkFinishInput(finish()).results).toHaveLength(
        Object.keys(CHECKS).length
      )
      for (const status of ["failed", "blocked", "requires_owner_approval"])
        expect(
          checkFinishInput(
            finish({ status, results: [result("data.not_quarantined")] })
          ).status
        ).toBe(status)
    })
    it("accepts passed_with_warnings with an optional warning", () => {
      const results = full({
        "supplier.health": { status: "passed_with_warnings" },
      })
      expect(
        checkFinishInput(finish({ status: "passed_with_warnings", results }))
          .status
      ).toBe("passed_with_warnings")
    })
    it("refuses passing statuses the results cannot support", () => {
      const refused = (status: string, results: CheckResult[]) =>
        codeOf(() => checkFinishInput(finish({ status, results })))
      const code = ["status_not_supported_by_results", 400]
      for (const status of ["passed", "passed_with_warnings"]) {
        expect(refused(status, full().slice(1))).toEqual(code)
        expect(refused(status, [result("data.not_quarantined")])).toEqual(code)
        for (const bad of ["failed", "blocked", "requires_owner_approval"])
          expect(
            refused(
              status,
              full({ "supplier.active": { status: bad as never } })
            )
          ).toEqual(code)
      }
      expect(
        refused(
          "passed",
          full({ "supplier.health": { status: "passed_with_warnings" } })
        )
      ).toEqual(code)
    })
    it("names the first offending check", () => {
      expect(() =>
        checkFinishInput(
          finish({
            results: full({ "supplier.active": { status: "blocked" } }),
          })
        )
      ).toThrow("supplier.active is blocked")
      expect(() =>
        checkFinishInput(
          finish({
            results: full().filter((r) => r.check_id !== "identity.sku"),
          })
        )
      ).toThrow("identity.sku has no result")
    })
    it("refuses ai_suggested evidence on a passing mandatory check, whatever the status", () => {
      for (const status of ["passed", "failed", "blocked"])
        expect(
          codeOf(() =>
            checkFinishInput(
              finish({
                status,
                results: full({
                  "supplier.active": { evidence: "ai_suggested" },
                }),
              })
            )
          )
        ).toEqual(["status_not_supported_by_results", 400])
      // A failing or optional ai_suggested result is allowed.
      expect(
        checkFinishInput(
          finish({
            status: "failed",
            results: [
              result("supplier.active", {
                status: "failed",
                evidence: "ai_suggested",
              }),
              result("supplier.health", { evidence: "ai_suggested" }),
            ],
          })
        ).status
      ).toBe("failed")
    })
    it("refuses a mandatory pass on unknown evidence, whatever the status", () => {
      for (const status of ["passed", "failed", "blocked"])
        expect(
          codeOf(() =>
            checkFinishInput(
              finish({
                status,
                results: full({ "supplier.active": { evidence: "unknown" } }),
              })
            )
          )
        ).toEqual(["status_not_supported_by_results", 400])
      // A blocked mandatory result may carry unknown evidence.
      expect(
        checkFinishInput(
          finish({
            status: "blocked",
            results: [
              result("supplier.active", {
                status: "blocked",
                evidence: "unknown",
              }),
            ],
          })
        ).status
      ).toBe("blocked")
    })
    it("lets a stage 9 result pass or warn only on assumed evidence", () => {
      for (const evidence of ["verified", "supplier_reported", "estimated"])
        for (const status of ["passed", "passed_with_warnings"])
          expect(
            codeOf(() =>
              checkFinishInput(
                finish({
                  status: "failed",
                  results: [
                    result("legal.safety", {
                      status: status as never,
                      evidence: evidence as never,
                    }),
                  ],
                })
              )
            )
          ).toEqual(["status_not_supported_by_results", 400])
      expect(
        checkFinishInput(
          finish({
            status: "failed",
            results: [
              result("legal.safety", {
                status: "failed",
                evidence: "verified",
              }),
            ],
          })
        ).status
      ).toBe("failed")
    })
    it("lets an optional result only pass or warn", () => {
      for (const bad of ["failed", "blocked", "requires_owner_approval"])
        expect(
          codeOf(() =>
            checkFinishInput(
              finish({
                status: "failed",
                results: [result("supplier.health", { status: bad as never })],
              })
            )
          )
        ).toEqual(["status_not_supported_by_results", 400])
    })
    describe("dependencies of a passing run", () => {
      const without = (key: string) => {
        const d = deps()
        delete d[key]
        return d
      }
      const keys = Object.keys(deps())
      const bad = (d: unknown, status = "passed") =>
        codeOf(() => checkFinishInput(finish({ status, dependencies: d })))
      const cost = (over: Record<string, unknown> = {}) => ({
        currency: "EUR",
        amount_minor: "100",
        includes_vat: false,
        ...over,
      })
      it("accepts a complete set for passed and passed_with_warnings", () => {
        expect(checkFinishInput(finish()).status).toBe("passed")
        expect(
          checkFinishInput(
            finish({
              status: "passed_with_warnings",
              dependencies: deps({
                sellable: { v1: true, v2: false },
                costs: { v2: cost({ amount_minor: "0" }), v1: cost() },
              }),
            })
          ).status
        ).toBe("passed_with_warnings")
      })
      it.each(keys)("refuses a missing %s", (key) => {
        for (const status of ["passed", "passed_with_warnings"])
          expect(bad(without(key), status)).toEqual([
            "invalid_dependencies",
            400,
          ])
      })
      it("refuses unknown keys and wrong types", () => {
        const wrong: Record<string, unknown> = {
          rule_version: 1,
          link_content_hash: 5,
          catalogue_hash: null,
          price_hash: "",
          cost_inputs_hash: [],
          attestations_hash: {},
          setup_hash: "",
          supplier_active: false,
          quarantined: true,
          research_disqualified: "no",
          cost_threshold_bp: "500",
          sellable: { v1: "yes" },
          costs: { v1: { currency: "EUR" } },
        }
        expect(Object.keys(wrong).sort()).toEqual([...keys].sort())
        expect(bad(deps({ extra: 1 }))).toEqual(["invalid_dependencies", 400])
        for (const [k, v] of Object.entries(wrong))
          expect(bad(deps({ [k]: v }))).toEqual(["invalid_dependencies", 400])
        expect(bad(deps({ cost_threshold_bp: 1.5 }))[0]).toBe(
          "invalid_dependencies"
        )
        expect(bad(deps({ sellable: [] }))[0]).toBe("invalid_dependencies")
      })
      it.each([
        ["research disqualifies", { research_disqualified: true }],
        ["no link content hash", { link_content_hash: null }],
        ["empty link content hash", { link_content_hash: "" }],
        ["empty sellable", { sellable: {} }],
        ["empty costs", { costs: {} }],
        ["both maps empty", { sellable: {}, costs: {} }],
        ["a variant without a cost", { sellable: { v1: true, v2: true } }],
        ["a cost without a variant", { costs: { v1: cost(), v2: cost() } }],
        ["different variants", { costs: { v2: cost() } }],
        [
          "no variant sellable",
          {
            sellable: { v1: false, v2: false },
            costs: { v1: cost(), v2: cost() },
          },
        ],
        ["a null cost", { costs: { v1: null } }],
        ["a negative cost", { costs: { v1: cost({ amount_minor: "-1" }) } }],
        ["a decimal cost", { costs: { v1: cost({ amount_minor: "1.5" }) } }],
        ["a padded cost", { costs: { v1: cost({ amount_minor: "007" }) } }],
        ["an empty cost", { costs: { v1: cost({ amount_minor: "" }) } }],
        ["a numeric cost", { costs: { v1: cost({ amount_minor: 100 }) } }],
        ["another currency", { costs: { v1: cost({ currency: "USD" }) } }],
        ["a cost with VAT", { costs: { v1: cost({ includes_vat: true }) } }],
        [
          "an unknown VAT basis",
          { costs: { v1: cost({ includes_vat: null }) } },
        ],
      ] as [string, Record<string, unknown>][])("refuses %s", (_name, over) => {
        for (const status of ["passed", "passed_with_warnings"])
          expect(bad(deps(over), status)).toEqual(["invalid_dependencies", 400])
        // A run that does not pass may store the same facts.
        expect(
          checkFinishInput(
            finish({ status: "failed", dependencies: deps(over) })
          ).status
        ).toBe("failed")
      })
      it("needs the run's own rule version, for a passing run only", () => {
        for (const status of ["passed", "passed_with_warnings"] as const) {
          checkRuleVersion(status, deps(), "validation-v1")
          expect(
            codeOf(() => checkRuleVersion(status, deps(), "validation-v2"))
          ).toEqual(["invalid_dependencies", 400])
        }
        checkRuleVersion("failed", deps(), "validation-v2")
      })
      it("lets other statuses carry partial dependencies", () => {
        for (const status of ["failed", "blocked", "requires_owner_approval"])
          expect(
            checkFinishInput(
              finish({
                status,
                results: [result("data.not_quarantined")],
                dependencies: { rule_version: "validation-v1" },
              })
            ).status
          ).toBe(status)
      })
    })
    it("refuses pending, expired and unknown statuses", () => {
      for (const status of ["pending", "expired", "weird"])
        expect(codeOf(() => checkFinishInput(finish({ status })))[1]).toBe(400)
    })
    it("refuses duplicate check IDs with duplicate_check", () => {
      expect(
        codeOf(() =>
          checkFinishInput(
            finish({
              results: [
                result("data.not_quarantined"),
                result("data.not_quarantined"),
              ],
            })
          )
        )
      ).toEqual(["duplicate_check", 400])
    })
    it("refuses unknown checks, catalogue mismatches and bad results", () => {
      const bad = [
        { results: [] },
        { results: "x" },
        { results: [{ ...result("data.not_quarantined"), check_id: "nope" }] },
        {
          results: [
            { ...result("data.not_quarantined"), check_id: "constructor" },
          ],
        },
        { results: [result("data.not_quarantined", { stage: 2 })] },
        { results: [result("data.not_quarantined", { mandatory: false })] },
        {
          results: [
            result("data.not_quarantined", { status: "pending" as never }),
          ],
        },
        {
          results: [
            result("data.not_quarantined", { evidence: "guess" as never }),
          ],
        },
        { results: [result("data.not_quarantined", { message: "" })] },
        { results: [result("data.not_quarantined", { details: [] as never })] },
        { results: [null] },
        { input_hash: "" },
        { dependencies: null },
      ]
      for (const over of bad)
        expect(codeOf(() => checkFinishInput(finish(over)))[1]).toBe(400)
    })
    it("refuses more results than the catalogue has checks", () => {
      const ids = Object.keys(CHECKS) as CheckId[]
      const results = [...ids, ids[0]].map((id) => result(id))
      expect(codeOf(() => checkFinishInput(finish({ results })))[1]).toBe(400)
    })
  })
})
