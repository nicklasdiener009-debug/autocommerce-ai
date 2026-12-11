import {
  ConsentRuleError,
  DOUBLE_OPT_IN_TTL_MS,
  checkConsentSource,
  currentConsent,
  nextConsent,
  normaliseAddress,
  planAudience,
  sendEligibility,
  subjectKey,
  tokenHash,
  SUBJECT_KEY,
  type ConsentRecord,
} from "../consent"

const now = new Date("2026-12-11T12:00:00.000Z")
const rec = (over: Partial<ConsentRecord> = {}): ConsentRecord => ({
  status: "pending",
  source: "signup_form",
  token_hash: tokenHash("tok"),
  recorded_at: new Date(now.getTime() - 1000),
  ...over,
})
const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as ConsentRuleError).code
  }
  return "no_error"
}

describe("consent rules", () => {
  it("never accepts an order or a transactional step as consent", () => {
    for (const s of ["order", "checkout", "purchase", "transactional", "account_creation", "prechecked_box"]) {
      expect(code(() => checkConsentSource(s))).toBe("order_is_not_consent")
    }
    expect(code(() => checkConsentSource("newsletter_magic"))).toBe("invalid_source")
    expect(checkConsentSource("signup_form")).toBe("signup_form")
  })

  it("normalises addresses into store-scoped keys without keeping the address", () => {
    expect(normaliseAddress("  Person@Example.TEST ")).toBe("person@example.test")
    const a = subjectKey("sc_a", "Person@Example.test")
    expect(a).toMatch(SUBJECT_KEY)
    expect(a).toBe(subjectKey("sc_a", "person@example.test "))
    expect(a).not.toBe(subjectKey("sc_b", "person@example.test"))
    expect(a).not.toContain("person")
    expect(code(() => normaliseAddress("not an address"))).toBe("invalid_address")
    expect(code(() => normaliseAddress(42 as never))).toBe("invalid_address")
    expect(code(() => normaliseAddress(`${"a".repeat(310)}@example.test`))).toBe("invalid_address")
  })

  it("double opt-in: request, confirm with the token, never with another", () => {
    expect(nextConsent(null, { kind: "request", token_hash: "h" }, now)).toEqual({ write: true, status: "pending", source: "signup_form", token_hash: "h" })
    expect(code(() => nextConsent(rec(), { kind: "confirm", token: "other" }, now))).toBe("invalid_token")
    expect(code(() => nextConsent(null, { kind: "confirm", token: "tok" }, now))).toBe("not_pending")
    expect(code(() => nextConsent(rec({ token_hash: null }), { kind: "confirm", token: "tok" }, now))).toBe("not_pending")
    expect(code(() => nextConsent(rec({ status: "confirmed" }), { kind: "confirm", token: "tok" }, now))).toBe("not_pending")
    expect(
      code(() =>
        nextConsent(rec({ recorded_at: new Date(now.getTime() - DOUBLE_OPT_IN_TTL_MS - 1) }), { kind: "confirm", token: "tok" }, now)
      )
    ).toBe("token_expired")
    expect(nextConsent(rec(), { kind: "confirm", token: "tok" }, now)).toEqual({
      write: true,
      status: "confirmed",
      source: "double_opt_in_confirmation",
      token_hash: null,
    })
  })

  it("a new signup never re-opens a confirmed consent; withdrawal is always allowed and idempotent", () => {
    expect(nextConsent(rec({ status: "confirmed" }), { kind: "request", token_hash: "x" }, now)).toEqual({ write: false, status: "confirmed" })
    expect(nextConsent(rec({ status: "withdrawn" }), { kind: "request", token_hash: "x" }, now)).toMatchObject({ write: true, status: "pending" })
    expect(nextConsent(rec({ status: "confirmed" }), { kind: "withdraw", source: "unsubscribe_link" }, now)).toEqual({
      write: true,
      status: "withdrawn",
      source: "unsubscribe_link",
      token_hash: null,
    })
    expect(nextConsent(null, { kind: "withdraw", source: "admin_withdrawal" }, now)).toMatchObject({ write: true, status: "withdrawn" })
    expect(nextConsent(rec({ status: "withdrawn" }), { kind: "withdraw", source: "unsubscribe_link" }, now)).toEqual({ write: false, status: "withdrawn" })
  })

  it("the newest record wins", () => {
    const old = rec({ status: "confirmed", recorded_at: new Date(1) })
    const newer = rec({ status: "withdrawn", recorded_at: new Date(2) })
    expect(currentConsent([newer, old])).toBe(newer)
    expect(currentConsent([old, newer])).toBe(newer)
    expect(currentConsent([])).toBeNull()
  })

  it("suppression wins over any consent; only confirmed consent may receive marketing", () => {
    expect(sendEligibility({ status: "confirmed" }, true)).toEqual({ eligible: false, reason: "suppressed" })
    expect(sendEligibility(null, false)).toEqual({ eligible: false, reason: "no_consent" })
    expect(sendEligibility({ status: "pending" }, false)).toEqual({ eligible: false, reason: "consent_pending" })
    expect(sendEligibility({ status: "withdrawn" }, false)).toEqual({ eligible: false, reason: "consent_withdrawn" })
    expect(sendEligibility({ status: "confirmed" }, false)).toEqual({ eligible: true })
  })

  it("plans an audience: unique, sorted, counted exclusions", () => {
    const status: Record<string, "pending" | "confirmed" | "withdrawn"> = { a: "confirmed", b: "confirmed", c: "pending", d: "withdrawn" }
    const plan = planAudience(["b", "a", "a", "c", "d", "e"], (s) => (status[s] ? { status: status[s] } : null), (s) => s === "b")
    expect(plan).toEqual({
      requested: 5,
      eligible: ["a"],
      excluded: { suppressed: 1, no_consent: 1, consent_pending: 1, consent_withdrawn: 1 },
    })
  })
})
