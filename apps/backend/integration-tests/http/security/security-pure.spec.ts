import { acEnvironment } from "../../../src/lib/ops/governance-port"
import {
  effectiveSetting,
  type AutonomySettingView,
} from "../../../src/lib/governance/policy"
import { canonicalJson } from "../../../src/lib/governance/canonical"
import { classify, detectSignals } from "../../../src/lib/support/classify"
import { csvText } from "../../../src/lib/finance/csv"

/**
 * AG-015-03b security review, proof-of-concept tests without a server
 * (docs/security/reviews/PROMPT-009-015-security-review.md).
 *
 * `it.failing` = an open finding: the test states the secure behaviour and
 * fails today, so Jest reports it as passing. When the owning package fixes
 * the finding, Jest reports "failing test passed" and the fixer turns it into
 * a plain `it`. Plain `it` = a protection that held (confirmed safe).
 *
 * Synthetic data only; no network.
 */

describe("SEC-0915-02 unknown AC_ENVIRONMENT value is treated as production", () => {
  // Fixed by PR 101 (unknown value -> misconfigured): now a plain test.
  it.each(["Staging", "prod", "stage", "PRODUCTION "])(
    "AC_ENVIRONMENT=%j must not resolve to production (the only environment that allows live effects)",
    (value) => {
      expect(acEnvironment({ AC_ENVIRONMENT: value })).not.toBe("production")
    }
  )

  it("an unset AC_ENVIRONMENT is development (fails closed for live effects)", () => {
    expect(acEnvironment({})).toBe("development")
  })
})

describe("SEC-0915-04 supplier submit sends an upper-case market, so market-scoped autonomy settings never match", () => {
  const base: Omit<AutonomySettingView, "id" | "market" | "level"> = {
    action: "supplier_order.submit",
    agent_id: null,
    store_id: null,
    supplier_id: null,
    risk: null,
    max_amount_minor: 100_000,
    currency: "eur",
    decision_ref: "D-019",
    set_at: new Date("2026-12-11T10:00:00Z"),
  }
  const settings: AutonomySettingView[] = [
    { ...base, id: "gaut_global", market: null, level: 4 },
    // The stricter rule an operator sets for one market. Governance only
    // accepts lower-case markets (modules/governance/rules.ts MARKET).
    { ...base, id: "gaut_nl", market: "nl", level: 3 },
  ]

  it.failing(
    "a submit for an NL order picks the stricter nl setting (flows.ts sends order.destination_country = 'NL')",
    () => {
      const chosen = effectiveSetting(settings, {
        action: "supplier_order.submit",
        actor: { type: "admin", id: "user_1" },
        store_id: "store_a",
        // exactly what workflows/supplier-orders/flows.ts passes today
        market: "NL",
        supplier_id: "sup_1",
        risk: "high",
      })
      expect(chosen?.id).toBe("gaut_nl")
    }
  )

  it("control: a lower-case market picks the nl setting", () => {
    const chosen = effectiveSetting(settings, {
      action: "supplier_order.submit",
      actor: { type: "admin", id: "user_1" },
      store_id: "store_a",
      market: "nl",
      supplier_id: "sup_1",
      risk: "high",
    })
    expect(chosen?.id).toBe("gaut_nl")
  })
})

describe("SEC-0915-05 support escalation signals can be hidden with invisible characters", () => {
  const ZWSP = "​"
  const SHY = "­"

  it("control: plain wording raises the escalation signals", () => {
    expect(
      detectSignals("I will file a chargeback with my bank", "en")
    ).toContain("chargeback")
    expect(
      classify("I will file a chargeback with my bank", "en").urgency
    ).toBe("urgent")
  })

  // Fixed in wave 2 (AG-010-01b): now a plain test.
  it("a zero-width space inside 'chargeback' still raises the chargeback signal", () => {
    expect(
      detectSignals(`I will file a charge${ZWSP}back with my bank`, "en")
    ).toContain("chargeback")
  })

  // Fixed in wave 2 (AG-010-01b): now a plain test.
  it("a soft hyphen inside 'lawyer' still raises the legal threat signal", () => {
    const control = detectSignals("My lawyer will contact you", "en")
    expect(control).toContain("legal_threat")
    expect(detectSignals(`My law${SHY}yer will contact you`, "en")).toContain(
      "legal_threat"
    )
  })
})

describe("confirmed safe (regression guards)", () => {
  it("CSV export neutralises formula cells, also inside quoted cells", () => {
    expect(csvText('=HYPERLINK("http://x")')).toBe(
      `"'=HYPERLINK(""http://x"")"`
    )
    for (const lead of ["=", "+", "-", "@", "\t", "\r"]) {
      expect(csvText(`${lead}1+1`).replace(/^"/, "").startsWith("'")).toBe(true)
    }
  })

  it("approval hashing rejects floats and non-plain values, so an amount cannot be smuggled as 12.0000001", () => {
    expect(() => canonicalJson({ amount: 12.5 })).toThrow()
    expect(() => canonicalJson({ at: new Date() })).toThrow()
    expect(() => canonicalJson({ a: undefined })).toThrow()
  })
})
