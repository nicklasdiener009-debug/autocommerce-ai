import {
  DenyAllGovernance,
  type Authorization,
  type AuthorizeRequest,
  type GovernancePort,
} from "../../ops/governance-port"
import {
  MARKET_ACTIVATE_ACTION,
  PENDING_CONSUMER_POLICY,
  TEST_MARKETS,
  activateMarket,
  getTestMarket,
  marketDefinitionHash,
  parseMarketDefinition,
  transitionMarket,
  type MarketDefinition,
} from ".."

const actor = { type: "admin" as const, id: "user_test" }

function fakeGovernance(
  decision: Authorization | Promise<Authorization>
): GovernancePort & { calls: AuthorizeRequest[] } {
  const calls: AuthorizeRequest[] = []
  return {
    calls,
    async authorize(req) {
      calls.push(req)
      return decision
    },
    async confirm() {},
    async isPaused() {
      return false
    },
  }
}

const reviewed = (): MarketDefinition => ({
  ...(getTestMarket("nl") as MarketDefinition),
  status: "reviewed",
  consumer_policy_ref: "policy-test-1",
})

describe("market definitions", () => {
  it("has test configuration for NL and DE only, all proposed and valid", () => {
    expect(Object.keys(TEST_MARKETS).sort()).toEqual(["de", "nl"])
    for (const m of Object.values(TEST_MARKETS)) {
      expect(parseMarketDefinition(m)).toEqual(m)
      expect(m.status).toBe("proposed")
      expect(m.currency).toBe("eur")
      expect(m.disclosures).toContain("TEST CONFIGURATION")
    }
    expect(TEST_MARKETS.nl.tax_config_ref).toContain("2100")
    expect(TEST_MARKETS.de.tax_config_ref).toContain("1900")
    expect(getTestMarket("fr")).toBeNull()
  })
  it("returns copies so callers cannot change the shared configuration", () => {
    const m = getTestMarket("de") as MarketDefinition
    m.countries.push("at")
    expect(TEST_MARKETS.de.countries).toEqual(["de"])
    expect(Object.isFrozen(TEST_MARKETS.nl.countries)).toBe(true)
    expect(Object.isFrozen(TEST_MARKETS.nl.shipping)).toBe(true)
  })
  it("rejects invalid definitions", () => {
    const m = getTestMarket("nl") as MarketDefinition
    expect(parseMarketDefinition({ ...m, currency: "usd" })).toBeNull()
    expect(parseMarketDefinition({ ...m, status: "live" })).toBeNull()
    expect(
      parseMarketDefinition({ ...m, configuration: "production" })
    ).toBeNull()
    expect(parseMarketDefinition({ ...m, countries: [] })).toBeNull()
    expect(parseMarketDefinition({ ...m, extra: true })).toBeNull()
  })
})

describe("market transitions", () => {
  it("allows the plain transitions and never activation", () => {
    const m = getTestMarket("nl") as MarketDefinition
    const r = transitionMarket(m, "reviewed")
    expect(r).toMatchObject({ ok: true, market: { status: "reviewed" } })
    expect(m.status).toBe("proposed")
    expect(transitionMarket(reviewed(), "proposed")).toMatchObject({ ok: true })
    expect(
      transitionMarket({ ...m, status: "active" }, "paused")
    ).toMatchObject({ ok: true })
    expect(
      transitionMarket({ ...m, status: "paused" }, "reviewed")
    ).toMatchObject({ ok: true })
    expect(transitionMarket(reviewed(), "active")).toEqual({
      ok: false,
      reason: "activation_requires_governance",
    })
    expect(transitionMarket(m, "paused")).toEqual({
      ok: false,
      reason: "invalid_transition:proposed->paused",
    })
  })
})

describe("market activation guard", () => {
  it("is denied by the default DenyAllGovernance binding", async () => {
    const r = await activateMarket(reviewed(), {
      governance: DenyAllGovernance,
      actor,
      idempotency_key: "mkt:nl:1",
    })
    expect(r).toMatchObject({ ok: false, reason: "governance_deny" })
  })
  it("activates only on allow and sends a complete market.activate request", async () => {
    const gov = fakeGovernance({ decision: "allow", policy_version: "p1" })
    const m = reviewed()
    const r = await activateMarket(m, {
      governance: gov,
      actor,
      idempotency_key: "mkt:nl:1",
    })
    expect(r).toMatchObject({
      ok: true,
      market: { code: "nl", status: "active" },
    })
    expect(m.status).toBe("reviewed")
    expect(gov.calls).toEqual([
      {
        actor,
        action: MARKET_ACTIVATE_ACTION,
        store_id: null,
        market: "nl",
        resource: { type: "market", id: "nl" },
        effect_mode: "live",
        params: {
          code: "nl",
          from_status: "reviewed",
          definition_hash: marketDefinitionHash(m),
        },
        risk: "high",
        idempotency_key: "mkt:nl:1",
      },
    ])
    const paused = await activateMarket(
      { ...m, status: "paused" },
      { governance: gov, actor, idempotency_key: "mkt:nl:2" }
    )
    expect(paused).toMatchObject({ ok: true })
  })
  it.each(["reviewed", "paused"] as const)(
    "activates only the %s snapshot sent for approval",
    async (status) => {
      const m = { ...reviewed(), status }
      const original = structuredClone(m)
      let approve!: (decision: Authorization) => void
      const gov = fakeGovernance(
        new Promise<Authorization>((resolve) => {
          approve = resolve
        })
      )
      const pending = activateMarket(m, {
        governance: gov,
        actor,
        idempotency_key: "mkt:nl:snapshot",
      })
      expect(gov.calls).toHaveLength(1)
      m.code = "de"
      m.consumer_policy_ref = PENDING_CONSUMER_POLICY
      m.shipping.note = "changed"
      m.supplier_eligibility.ships_to.push("de")
      m.disclosures.push("unapproved")
      approve({ decision: "allow", policy_version: "p1" })

      const result = await pending
      expect(gov.calls[0].params).toEqual({
        code: original.code,
        from_status: status,
        definition_hash: marketDefinitionHash(original),
      })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.market).toEqual({ ...original, status: "active" })
      expect(result.market.shipping).not.toBe(m.shipping)
      expect(result.market.supplier_eligibility.ships_to).not.toBe(
        m.supplier_eligibility.ships_to
      )
      expect(m.status).toBe(status)
    }
  )
  it("binds the approval to a canonical hash of the whole definition", () => {
    const m = reviewed()
    const h = marketDefinitionHash(m)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    // Key order does not matter; any field change does.
    const reordered = Object.fromEntries(
      Object.entries(m).reverse()
    ) as MarketDefinition
    expect(marketDefinitionHash(reordered)).toBe(h)
    expect(
      marketDefinitionHash({ ...m, disclosures: [...m.disclosures, "x"] })
    ).not.toBe(h)
    expect(
      marketDefinitionHash({ ...m, shipping: { ...m.shipping, note: "y" } })
    ).not.toBe(h)
  })
  it("refuses while the consumer policy is pending an owner decision", async () => {
    const gov = fakeGovernance({ decision: "allow", policy_version: "p1" })
    const m = { ...reviewed(), consumer_policy_ref: PENDING_CONSUMER_POLICY }
    expect(
      await activateMarket(m, { governance: gov, actor, idempotency_key: "k" })
    ).toEqual({
      ok: false,
      reason: "consumer_policy_pending",
    })
    expect(gov.calls).toHaveLength(0)
    expect(TEST_MARKETS.nl.consumer_policy_ref).toBe(PENDING_CONSUMER_POLICY)
  })
  it("treats require_approval as a refusal", async () => {
    const gov = fakeGovernance({
      decision: "require_approval",
      policy_version: "p1",
      reasons: ["level_3"],
      approval_request_id: "apr_1",
    })
    expect(
      await activateMarket(reviewed(), {
        governance: gov,
        actor,
        idempotency_key: "k",
      })
    ).toMatchObject({
      ok: false,
      reason: "governance_require_approval",
    })
  })
  it("refuses locally, without asking governance, when the request cannot be valid", async () => {
    const gov = fakeGovernance({ decision: "allow", policy_version: "p1" })
    const nl = reviewed()
    expect(
      await activateMarket(
        { ...nl, code: "fr", countries: ["fr"] },
        { governance: gov, actor, idempotency_key: "k" }
      )
    ).toEqual({ ok: false, reason: "market_not_configured" })
    expect(
      await activateMarket(
        { ...nl, currency: "usd" } as unknown as MarketDefinition,
        { governance: gov, actor, idempotency_key: "k" }
      )
    ).toEqual({ ok: false, reason: "invalid_market_definition" })
    expect(
      await activateMarket(
        { ...nl, status: "proposed" },
        { governance: gov, actor, idempotency_key: "k" }
      )
    ).toEqual({ ok: false, reason: "invalid_transition:proposed->active" })
    expect(
      await activateMarket(
        { ...nl, status: "active" },
        { governance: gov, actor, idempotency_key: "k" }
      )
    ).toEqual({ ok: false, reason: "invalid_transition:active->active" })
    expect(
      await activateMarket(nl, { governance: gov, actor, idempotency_key: "" })
    ).toEqual({ ok: false, reason: "idempotency_key_required" })
    expect(gov.calls).toHaveLength(0)
  })
})
