import { checkFinishInput } from "../../../modules/product-validation/rules"
import { validInputs } from "../__fixtures__/inputs"
import { CHECKS } from "../checks"
import { evaluateCommercial } from "../commercial"
import { evaluateRules, readiness } from "../rules"
import type {
  Attestation,
  ValidationDependencies,
  ValidationInputs,
} from "../types"

const dependencies: ValidationDependencies = {
  rule_version: "validation-v1",
  link_content_hash: "c1",
  catalogue_hash: "a",
  price_hash: "b",
  cost_inputs_hash: "c",
  attestations_hash: "d",
  setup_hash: "s",
  supplier_active: true,
  quarantined: false,
  research_disqualified: false,
  cost_threshold_bp: 1000,
  sellable: { ext_1: true },
  costs: {
    ext_1: { currency: "EUR", amount_minor: "1500", includes_vat: false },
  },
}

/** Rules, commercial checks, readiness and storage's finish guard together. */
const evaluate = (inputs: ValidationInputs) => {
  const results = [...evaluateRules(inputs), ...evaluateCommercial(inputs)]
  const ready = readiness(results)
  return { status: ready.status, results: [...results, ready.result] }
}
const accepted = (inputs: ValidationInputs) => {
  const { status, results } = evaluate(inputs)
  checkFinishInput({ status, results, input_hash: "h", dependencies })
  return status
}
const claimsText = () => {
  const i = validInputs()
  i.content["nl-NL"] = {
    title: "Duurzame mok",
    description: "Een mok van keramiek.",
  }
  return i
}
const claims = (
  decision: Attestation["decision"],
  catalogue_hash = validInputs().catalogue_hash
): Attestation => ({
  id: "vatt_claims",
  kind: "claims",
  decision,
  reason_code: "evidence_reviewed",
  catalogue_hash,
  decided_by: "user_1",
  decided_at: "2026-12-11T11:00:00.000Z",
})

describe("validation-v1 as a whole", () => {
  it("gives every catalogue check exactly once", () => {
    const ids = evaluate(validInputs()).results.map((r) => r.check_id)
    expect([...ids].sort()).toEqual(Object.keys(CHECKS).sort())
  })

  it("passes the valid fixture with warnings and storage accepts it", () => {
    expect(accepted(validInputs())).toBe("passed_with_warnings")
  })

  it.each([
    ["no attestations", { attestations: [] }, "blocked"],
    ["no entered costs", { cost_inputs: [] }, "blocked"],
    ["pending cost alert", { pending_cost_alert_ids: ["a1"] }, "blocked"],
    [
      "quarantined",
      { link: { ...validInputs().link, quarantine: ["x"] } },
      "failed",
    ],
  ] as [string, Partial<ValidationInputs>, string][])(
    "is not eligible: %s",
    (_name, patch, status) => {
      expect(accepted(validInputs(patch))).toBe(status)
    }
  )

  describe("flagged claims", () => {
    const withClaims = (...extra: Attestation[]) => {
      const i = claimsText()
      i.attestations = [...i.attestations, ...extra]
      return accepted(i)
    }
    it("needs an admin decision", () => {
      expect(withClaims()).toBe("requires_owner_approval")
    })
    it("passes with a warning once confirmed", () => {
      expect(withClaims(claims("confirmed"))).toBe("passed_with_warnings")
    })
    it("fails once rejected", () => {
      expect(withClaims(claims("rejected"))).toBe("failed")
    })
    it("ignores a confirmation of older content", () => {
      expect(withClaims(claims("confirmed", "old"))).toBe(
        "requires_owner_approval"
      )
    })
  })
})

describe("review fixes (whole system)", () => {
  const plain = () => {
    const i = validInputs()
    i.content = {
      "de-DE": { title: "Tasse", description: "Eine Tasse." },
      "nl-NL": { title: "Mok", description: "Een mok." },
    }
    return i
  }

  it("fails on a rejected claims attestation without flagged terms", () => {
    const i = plain()
    i.attestations = [...i.attestations, claims("rejected")]
    expect(accepted(i)).toBe("failed")
  })

  it("is blocked when a check result is absent, optional ones included", () => {
    const { results } = evaluate(validInputs())
    const without = results.filter((r) => r.check_id !== "supplier.health")
    expect(readiness(without).status).toBe("blocked")
  })

  it("is blocked when the last import did not succeed or cannot be traced", () => {
    const i = validInputs()
    i.link = { ...i.link, last_result: "quarantined" }
    expect(accepted(i)).toBe("failed")
    const j = validInputs()
    j.supplier_variants = [{ ...j.supplier_variants[0], cost_run_id: null }]
    expect(accepted(j)).toBe("blocked")
  })
})
