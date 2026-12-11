import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * AG-015-03b phase 2 security review of the PROMPT-009..015 wave 2 packages,
 * proof-of-concept tests without a server
 * (docs/org/reports/PROMPT-009-015/security/wave-2-security-review.md).
 *
 * `it.failing` = an open finding: the test states the secure behaviour and
 * fails today, so Jest reports it as passing. When the owning package fixes
 * the finding, Jest reports "failing test passed" and the fixer turns it into
 * a plain `it`. Plain `it` = a protection that held, or a demonstration where
 * the fix lives elsewhere (stated in the test name).
 *
 * Each block runs only when the package it targets is present in the tree
 * (the wave 2 packages land one by one), so the file is safe on main.
 * Synthetic data only; no network.
 */

const SRC = join(__dirname, "../../../src")
const has = (p: string) => existsSync(join(SRC, p))
const text = (p: string) => (has(p) ? readFileSync(join(SRC, p), "utf8") : "")
const when = (ok: boolean) => (ok ? describe : describe.skip)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const load = (p: string) => require(join(SRC, p))

when(text("lib/ops/governance-port.ts").includes("misconfigured"))(
  "SEC-0915-02 regression (lead fix PR 101): unknown AC_ENVIRONMENT fails closed",
  () => {
    it.each(["Staging", "prod", "stage", "PRODUCTION "])(
      "AC_ENVIRONMENT=%j resolves to misconfigured, never production",
      (value) => {
        const { acEnvironment } = load("lib/ops/governance-port")
        expect(acEnvironment({ AC_ENVIRONMENT: value })).toBe("misconfigured")
      }
    )

    it("unset on a NODE_ENV=production host is misconfigured; unset elsewhere is development", () => {
      const { acEnvironment } = load("lib/ops/governance-port")
      expect(acEnvironment({ NODE_ENV: "production" })).toBe("misconfigured")
      expect(acEnvironment({})).toBe("development")
    })

    it("the policy denies every governed action in a misconfigured environment", () => {
      const src = text("lib/governance/policy.ts")
      expect(src).toContain('input.environment === "misconfigured"')
      expect(src).toContain("environment_misconfigured")
    })
  }
)

when(has("lib/marketing-ops/claims.ts"))(
  "SEC-0915-26 creative claims checker misses obfuscated and common health and price claims (AG-013-02)",
  () => {
    const check = (headline: string, body = "Synthetic body.") =>
      load("lib/marketing-ops/claims").checkCreative(
        { headline, body, claims: [] },
        {}
      )

    it("control: a plain health claim is blocked", () => {
      expect(check("Cures back pain").passed).toBe(false)
    })

    it.failing.each([
      ["zero-width space", "Cu​res back pain"],
      ["soft hyphen", "Cu­res back pain"],
      ["health verbs", "Relieves joint pain and boosts immunity"],
      ["detox", "Detox and anti-aging"],
      ["dollar price", "Only $9.99"],
    ])("%s: %j is blocked", (_label, headline) => {
      expect(check(headline).passed).toBe(false)
    })
  }
)

when(has("lib/marketing-ops/consent.ts"))(
  "SEC-0915-27 consent subject keys are unkeyed SHA-256 of store id and address (AG-013-02)",
  () => {
    it.failing(
      "a subject key cannot be recomputed from a public store id and a guessed address",
      () => {
        const { subjectKey } = load("lib/marketing-ops/consent")
        const store = "sc_synthetic_store"
        const address = "victim@example.test"
        const guess = `msub_${createHash("sha256")
          .update(`${store}\n${address}`)
          .digest("hex")}`
        expect(subjectKey(store, address)).not.toBe(guess)
      }
    )
  }
)

when(
  has("lib/commerce-ceo/cycle.ts") &&
    text("lib/governance/agents.ts").includes("ceo_planner")
)(
  "SEC-0915-33 the CEO cycle checks pauses against an agent's first action only (AG-011-02)",
  () => {
    it.failing(
      "an advertising pause stops the ceo_planner step, which files campaign.draft requests",
      () => {
        const { pauseScopeFor } = load("lib/commerce-ceo/cycle")
        const { isPausedBy } = load("lib/governance/policy")
        const scope = pauseScopeFor(
          { kind: "agent", agent_id: "ceo_planner" },
          "sc_synthetic_store"
        )
        expect(
          isPausedBy([{ scope: "advertising", target: null }], scope)
        ).toBe(true)
      }
    )

    it("control: a price_changes pause does stop it (first action is price.propose)", () => {
      const { pauseScopeFor } = load("lib/commerce-ceo/cycle")
      const { isPausedBy } = load("lib/governance/policy")
      const scope = pauseScopeFor(
        { kind: "agent", agent_id: "ceo_planner" },
        "sc_synthetic_store"
      )
      expect(
        isPausedBy([{ scope: "price_changes", target: null }], scope)
      ).toBe(true)
    })
  }
)

when(
  has("modules/pricing/rules.ts") &&
    has("workflows/pricing/__tests__/fixtures.ts")
)(
  "SEC-0915-19 price proposal limits come from the caller's own cost model and rule set (AG-012-02)",
  () => {
    // Demonstration: the fix belongs in proposePrice (server-side cost model
    // and rule set), so this pure check does not flip by itself. The HTTP
    // variant is described in the review.
    it("demonstrates: the same 90 % cut is refused with the store's costs and accepted with invented zero costs", () => {
      const { checkProposal } = load("modules/pricing/rules")
      const fx = load("workflows/pricing/__tests__/fixtures")
      const args = (inputs: unknown) => ({
        source: "admin" as const,
        inputs,
        current_minor: 2000,
        proposed_minor: 200,
        last_change_at: null,
        cost_observed_at: fx.NOW.toISOString(),
        now: fx.NOW,
      })
      const honest = checkProposal(args(fx.inputs()))
      expect(honest.ok).toBe(false)

      const base = fx.inputs()
      const invented = {
        ...base,
        cost_model: fx.costModel("acstore_a", "variant_1", {
          supplier_cost: 0,
          supplier_shipping: 0,
          payment_fee: 0,
        }),
        rule_set: { ...base.rule_set, max_change_bp: 10000 },
        evidence: {
          ...base.evidence,
          fee_schedule: { fee_bp: 0, fee_fixed_minor: 0, class: "known" },
        },
      }
      const forged = checkProposal(args(invented))
      expect(forged.ok).toBe(true)
      expect(forged.preview.new_margin_bp).toBeGreaterThanOrEqual(
        forged.preview.min_margin_bp
      )
    })
  }
)
