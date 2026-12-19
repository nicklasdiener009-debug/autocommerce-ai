import fc from "fast-check"
import { getTestMarket, type MarketDefinition } from "../../markets"
import type { RoutingInput } from "../../order-ops/routing"
import {
  ACTIVATABLE_FROM,
  DEFAULT_STOREFRONT_CONFIG,
  STORE_STATUSES,
  StoreRegistryError,
  applyLocalisationChange,
  assertActivatable,
  assertPlainTransition,
  crossStoreReport,
  isStoreStatus,
  localisationGate,
  medusaAmountToMinor,
  parseProvisionSpec,
  parseSupplierRules,
  planProvisioning,
  plainTransitions,
  publicStorefrontConfig,
  regionalRoutingInput,
  registrySpecKey,
  storeLaunchInput,
  type ProvisionSnapshot,
  type StoreFigure,
} from ".."

const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as StoreRegistryError).code
  }
  return "no_error"
}

const rawSpec = (over: Record<string, unknown> = {}) => ({
  name: "Store One",
  brand: "Brand",
  niche: "kitchen",
  markets: ["nl"],
  languages: ["nl-NL"],
  currencies: ["eur"],
  storefront_url: "http://localhost:8000",
  policy_refs: {
    terms: "t-v1",
    privacy: "p-v1",
    returns: "r-v1",
    imprint: "i-v1",
  },
  ...over,
})

describe("status machine", () => {
  it("never reaches active through a plain transition, from any status", () => {
    fc.assert(
      fc.property(fc.constantFrom(...STORE_STATUSES), (from) => {
        expect(code(() => assertPlainTransition(from, "active"))).toBe(
          "activation_requires_governance"
        )
        expect(plainTransitions(from)).not.toContain("active")
      })
    )
  })

  it("allows exactly the table and nothing else", () => {
    const allowed = new Set([
      "draft>staging",
      "draft>archived",
      "staging>draft",
      "staging>archived",
      "active>paused",
      "paused>staging",
      "paused>archived",
    ])
    for (const from of STORE_STATUSES)
      for (const to of STORE_STATUSES) {
        if (to === "active") continue
        const r = code(() => assertPlainTransition(from, to))
        expect([`${from}>${to}`, r]).toEqual([
          `${from}>${to}`,
          allowed.has(`${from}>${to}`) ? "no_error" : "invalid_transition",
        ])
      }
  })

  it("activates only from staging or paused", () => {
    for (const s of STORE_STATUSES)
      expect(code(() => assertActivatable(s))).toBe(
        ACTIVATABLE_FROM.includes(s) ? "no_error" : "invalid_transition"
      )
    expect(isStoreStatus("live")).toBe(false)
    expect(isStoreStatus("paused")).toBe(true)
  })
})

describe("provisioning spec", () => {
  it("parses a valid spec with defaults and maps it to store_launch", () => {
    const { spec, markets } = parseProvisionSpec(
      rawSpec({ markets: ["nl", "de"], languages: ["nl-NL", "de-DE"] })
    )
    expect(spec).toMatchObject({
      initial_status: "draft",
      automation_policy_refs: [],
      stock_location_id: null,
    })
    expect(spec.storefront).toEqual(DEFAULT_STOREFRONT_CONFIG)
    expect(markets.map((m) => m.code)).toEqual(["nl", "de"])
    expect(storeLaunchInput(spec)).toEqual({
      name: "Store One",
      market: "nl",
      locales: ["nl-NL", "de-DE"],
      storefront_url: "http://localhost:8000",
      stock_location_id: null,
    })
  })

  it.each([
    [{ markets: ["fr"] }, "has no configuration"],
    [{ markets: ["nl", "nl"] }, "duplicate market"],
    [{ languages: ["de-DE"] }, "not a language"],
    [{ currencies: ["xyz"] }, "not supported"],
    [{ currencies: ["sek"] }, "needs eur"],
    [{ currencies: ["eur", "sek"] }, "eur only"],
    [{ name: "bad\u0007name" }, "control"],
    [{ policy_refs: { terms: "t", privacy: "p", returns: "r" } }, "imprint"],
    [{ automation_policy_refs: ["a", "a"] }, "duplicate ref"],
    [{ initial_status: "active" }, "initial_status"],
    [{ unknown: 1 }, "unknown"],
  ])("refuses %j", (over, message) => {
    expect(() => parseProvisionSpec(rawSpec(over))).toThrow(
      expect.objectContaining({ code: "invalid_request", status: 400 })
    )
    expect(() => parseProvisionSpec(rawSpec(over))).toThrow(
      new RegExp(message as string, "i")
    )
  })

  it("refuses a missing body", () => {
    expect(code(() => parseProvisionSpec(undefined))).toBe("invalid_request")
  })

  it("keys the registry part independently of set order, and includes the storefront config", () => {
    const a = parseProvisionSpec(
      rawSpec({
        markets: ["nl", "de"],
        languages: ["nl-NL", "de-DE"],
        automation_policy_refs: ["x", "y"],
      })
    ).spec
    const b = parseProvisionSpec(
      rawSpec({
        markets: ["nl", "de"],
        languages: ["de-DE", "nl-NL"],
        automation_policy_refs: ["y", "x"],
      })
    ).spec
    expect(registrySpecKey(a)).toBe(registrySpecKey(b))
    const c = {
      ...a,
      storefront: {
        ...a.storefront,
        theme: { ...a.storefront.theme, radius_px: 1 },
      },
    }
    expect(registrySpecKey(c)).not.toBe(registrySpecKey(a))
    expect(registrySpecKey({ ...a, brand: "Other" })).not.toBe(
      registrySpecKey(a)
    )
  })
})

describe("storefront projection", () => {
  it("returns only allow-listed fields of one entry", () => {
    const entry = {
      store_id: "acstore_1",
      brand: "B",
      status: "active",
      markets: ["nl"],
      languages: ["nl-NL"],
      currencies: ["eur"],
      storefront_config: DEFAULT_STOREFRONT_CONFIG,
      niche: "secret",
      policy_refs: { terms: "secret-ref" },
      automation_policy_refs: ["secret-auto"],
      sales_channel_id: "sc_secret",
    }
    const p = publicStorefrontConfig(entry)
    expect(Object.keys(p).sort()).toEqual([
      "brand",
      "currencies",
      "default_locale",
      "legal_pages",
      "locales",
      "markets",
      "status",
      "store_id",
      "theme",
    ])
    expect(JSON.stringify(p)).not.toMatch(/secret/)
    expect(p.default_locale).toBe("nl-NL")
    expect(() =>
      publicStorefrontConfig({
        ...entry,
        storefront_config: { theme: {} } as any,
      })
    ).toThrow()
  })
})

describe("provisioning plan", () => {
  const { spec, markets } = parseProvisionSpec(rawSpec())
  const empty: ProvisionSnapshot = {
    channel: null,
    profile: null,
    entry: null,
    key: null,
    list: null,
    stock_locations: [{ id: "sloc_1" }],
    channel_location_ids: [],
    regions: [{ id: "reg_nl", currency_code: "EUR", countries: ["NL"] }],
  }

  it("creates everything for a new store", () => {
    const plan = planProvisioning(spec, markets, empty)
    expect(plan).toMatchObject({
      valid: true,
      already_provisioned: false,
      problems: [],
    })
    expect(plan.steps.map((s) => `${s.resource}:${s.action}`)).toEqual([
      "sales_channel:create",
      "publishable_key:create",
      "key_channel_link:link",
      "price_list:create",
      "stock_location_link:link",
      "region:reuse",
      "store_profile:create",
      "registry_entry:create",
    ])
  })

  it("reuses a complete store and recognises a repeat", () => {
    const snap: ProvisionSnapshot = {
      ...empty,
      channel: { id: "sc_1", is_disabled: false },
      key: { id: "apk_1", revoked: false, channel_ids: ["sc_1"] },
      list: { id: "plist_1" },
      channel_location_ids: ["sloc_1"],
      profile: {
        id: "acstore_1",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "http://localhost:8000",
      },
      entry: {
        store_id: "acstore_1",
        spec_key: registrySpecKey(spec),
        status: "draft",
      },
    }
    const plan = planProvisioning(spec, markets, snap)
    expect(plan).toMatchObject({ valid: true, already_provisioned: true })
    expect(plan.steps.every((s) => s.action === "reuse")).toBe(true)
    // the profile exists but has no registry entry yet: adoption
    const adopt = planProvisioning(spec, markets, { ...snap, entry: null })
    expect(adopt).toMatchObject({ valid: true, already_provisioned: false })
    expect(adopt.steps[adopt.steps.length - 1]).toMatchObject({
      resource: "registry_entry",
      action: "create",
    })
  })

  it("refuses a channel that other keys use or that is the default", () => {
    const own: ProvisionSnapshot = {
      ...empty,
      channel: { id: "sc_1", is_disabled: false },
      key: { id: "apk_1", revoked: false, channel_ids: ["sc_1"] },
      channel_key_ids: ["apk_1"],
      channel_is_default: false,
    }
    const codes = (snap: ProvisionSnapshot) =>
      planProvisioning(spec, markets, snap).problems.map((p) => p.code)
    expect(codes(own)).toEqual([])
    expect(codes({ ...own, channel_key_ids: ["apk_1", "apk_other"] })).toEqual([
      "channel_shared",
    ])
    expect(
      codes({ ...own, key: null, channel_key_ids: ["apk_other"] })
    ).toEqual(["channel_shared"])
    expect(codes({ ...own, channel_is_default: true })).toEqual([
      "channel_shared",
    ])
    // no channel yet: nothing to share
    expect(
      codes({
        ...empty,
        channel_key_ids: ["apk_other"],
        channel_is_default: true,
      })
    ).toEqual([])
  })

  it("reports every problem it finds", () => {
    const snap: ProvisionSnapshot = {
      ...empty,
      channel: { id: "sc_1", is_disabled: true },
      key: { id: "apk_1", revoked: true, channel_ids: ["sc_1", "sc_other"] },
      profile: {
        id: "acstore_1",
        market: "de",
        locales: ["de-DE"],
        storefront_url: "http://x",
      },
      entry: { store_id: "acstore_1", spec_key: "other", status: "active" },
      regions: [{ id: "reg_x", currency_code: "usd", countries: ["nl"] }],
    }
    const plan = planProvisioning(spec, markets, snap)
    expect(plan.valid).toBe(false)
    expect(plan.problems.map((p) => p.code).sort()).toEqual(
      [
        "channel_disabled",
        "key_revoked",
        "key_shared",
        "region_missing",
        "store_exists",
        "store_exists",
      ].sort()
    )
    expect(
      planProvisioning(spec, markets, { ...empty, stock_locations: [] })
        .problems[0].code
    ).toBe("stock_location_required")
    expect(
      planProvisioning(spec, markets, {
        ...empty,
        stock_locations: [{ id: "a" }, { id: "b" }],
      }).problems[0].code
    ).toBe("stock_location_required")
    const named = parseProvisionSpec(rawSpec({ stock_location_id: "sloc_x" }))
    expect(
      planProvisioning(named.spec, named.markets, empty).problems[0].code
    ).toBe("stock_location_not_found")
    const ok = parseProvisionSpec(rawSpec({ stock_location_id: "sloc_1" }))
    const linked = planProvisioning(ok.spec, ok.markets, {
      ...empty,
      channel_location_ids: ["sloc_1"],
    })
    expect(
      linked.steps.find((s) => s.resource === "stock_location_link")
    ).toMatchObject({ action: "reuse", id: "sloc_1" })
  })
})

describe("localisation", () => {
  const H1 = "1".repeat(64)
  const H2 = "2".repeat(64)
  const admin = { type: "admin" as const, id: "user_1" }
  const job = { type: "system" as const, id: "job" }
  const row = (
    status: "missing" | "machine_draft" | "reviewed",
    content_hash: string | null
  ) => ({ product_id: "p", locale: "nl-NL", status, content_hash })

  it("records drafts from anyone and reviews only the exact draft by an admin", () => {
    expect(
      applyLocalisationChange(
        null,
        { status: "machine_draft", content_hash: H1 },
        job
      )
    ).toEqual({ status: "machine_draft", content_hash: H1 })
    expect(
      applyLocalisationChange(row("reviewed", H1), { status: "missing" }, job)
    ).toEqual({ status: "missing", content_hash: null })
    expect(
      code(() =>
        applyLocalisationChange(null, { status: "machine_draft" }, job)
      )
    ).toBe("invalid_request")
    expect(
      code(() =>
        applyLocalisationChange(
          row("machine_draft", H1),
          { status: "reviewed", content_hash: H1 },
          job
        )
      )
    ).toBe("forbidden")
    expect(
      code(() =>
        applyLocalisationChange(
          row("machine_draft", H1),
          { status: "reviewed", content_hash: H1 },
          { type: "agent", id: "a" }
        )
      )
    ).toBe("forbidden")
    expect(
      code(() =>
        applyLocalisationChange(
          row("machine_draft", H1),
          { status: "reviewed", content_hash: "x" },
          admin
        )
      )
    ).toBe("invalid_request")
    expect(
      code(() =>
        applyLocalisationChange(
          null,
          { status: "reviewed", content_hash: H1 },
          admin
        )
      )
    ).toBe("nothing_to_review")
    expect(
      code(() =>
        applyLocalisationChange(
          row("missing", null),
          { status: "reviewed", content_hash: H1 },
          admin
        )
      )
    ).toBe("nothing_to_review")
    expect(
      code(() =>
        applyLocalisationChange(
          row("machine_draft", H1),
          { status: "reviewed", content_hash: H2 },
          admin
        )
      )
    ).toBe("review_stale")
    expect(
      applyLocalisationChange(
        row("machine_draft", H1),
        { status: "reviewed", content_hash: H1 },
        admin
      )
    ).toEqual({ status: "reviewed", content_hash: H1 })
  })

  it("publishes only when every required locale is reviewed", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom(
            "missing",
            "machine_draft",
            "reviewed"
          ) as fc.Arbitrary<"missing" | "machine_draft" | "reviewed">,
          { minLength: 1, maxLength: 4 }
        ),
        (statuses) => {
          const locales = statuses.map((_, i) => `l${i}`)
          const rows = statuses.map((status, i) => ({
            product_id: "p",
            locale: `l${i}`,
            status,
            content_hash: null,
          }))
          const gate = localisationGate(rows, locales)
          expect(gate.publishable).toBe(statuses.every((s) => s === "reviewed"))
          expect(gate.blocking.length).toBe(
            statuses.filter((s) => s !== "reviewed").length
          )
        }
      )
    )
    expect(localisationGate([], ["nl-NL"])).toMatchObject({
      publishable: false,
      blocking: [{ locale: "nl-NL", status: "missing" }],
    })
    expect(localisationGate([], []).publishable).toBe(false)
  })
})

describe("regional routing input", () => {
  const nl = getTestMarket("nl") as MarketDefinition
  const de = getTestMarket("de") as MarketDefinition
  const offer = (supplier_id: string, ships_to: string[] | null) => ({
    variant_id: "v1",
    supplier_id,
    supplier_variant_ref: `R-${supplier_id}`,
    supplier_active: true,
    link_quarantined: false,
    sellable: "in_stock" as const,
    stock_observed_at: "2026-12-11T00:00:00.000Z",
    cost_minor: 100,
    cost_currency: "eur",
    approved_cost_minor: 100,
    cost_alert_threshold_bp: 500,
    ships_to,
    reliability_bp: null,
    preferred: false,
  })
  const input = (
    destination_country: string,
    offers: RoutingInput["offers"]
  ): RoutingInput => ({
    order_id: "o1",
    store_id: "sc_1",
    destination_country,
    currency: "eur",
    lines: [{ order_line_id: "l1", variant_id: "v1", quantity: 1 }],
    offers,
    rules: { max_stock_age_s: 3600, allow_split: true },
    now: "2026-12-11T00:10:00.000Z",
  })

  it("narrows ships_to to the market, drops blocked suppliers and keeps unknown as unknown", () => {
    const r = regionalRoutingInput(
      input("NL", [
        offer("s1", ["NL", "DE"]),
        offer("s2", ["DE"]),
        offer("s3", null),
        offer("s4", ["NL"]),
      ]),
      {
        store_markets: ["nl"],
        markets: [nl, de],
        rules: { nl: { blocked_supplier_ids: ["s4"] } },
      }
    )
    expect(r.market).toBe("nl")
    expect(r.input.offers.map((o) => [o.supplier_id, o.ships_to])).toEqual([
      ["s1", ["NL"]],
      ["s2", []],
      ["s3", null],
    ])
    expect(r.excluded).toEqual([
      { variant_id: "v1", supplier_id: "s4", reason: "blocked_for_market" },
    ])
    expect(
      regionalRoutingInput(input("NL", [offer("s1", ["nl"])]), {
        store_markets: ["nl"],
        markets: [nl],
      }).input.offers[0].ships_to
    ).toEqual(["nl"])
  })

  it("refuses a destination outside the store's markets", () => {
    expect(
      code(() =>
        regionalRoutingInput(input("DE", []), {
          store_markets: ["nl"],
          markets: [nl, de],
        })
      )
    ).toBe("destination_not_in_store_markets")
    expect(
      code(() =>
        regionalRoutingInput(input("FR", []), {
          store_markets: ["nl", "de"],
          markets: [nl, de],
        })
      )
    ).toBe("destination_not_in_store_markets")
  })

  it("validates supplier rules", () => {
    expect(
      parseSupplierRules({ nl: { blocked_supplier_ids: ["b", "a", "b"] } }, [
        "nl",
      ])
    ).toEqual({ nl: { blocked_supplier_ids: ["a", "b"] } })
    for (const bad of [
      null,
      [],
      { de: { blocked_supplier_ids: [] } },
      { nl: { blocked_supplier_ids: ["bad id"] } },
      { nl: { other: 1 } },
      { nl: null },
    ])
      expect(code(() => parseSupplierRules(bad, ["nl"]))).toBe(
        "invalid_request"
      )
  })
})

describe("cross-store report", () => {
  const now = new Date("2026-12-11T12:00:00.000Z")
  const fig = (
    store_id: string,
    currency: string,
    revenue_minor: number,
    label: StoreFigure["label"] = "actual"
  ): StoreFigure => ({
    store_id,
    currency,
    revenue_minor,
    order_count: 2,
    label,
  })
  const rate = (over: Record<string, unknown> = {}) => ({
    base: "sek",
    quote: "eur",
    rate_ppm: 87_000,
    source: "simulation-fixed",
    observed_at: "2026-12-11T11:00:00.000Z",
    version: "sim-1",
    ...over,
  })
  const opts = (rates: unknown[] = []) => ({
    reporting_currency: "eur",
    rates,
    now,
    max_age_s: 86400,
    rounding: "round_half_up" as const,
  })

  it("takes same-currency stores as they are and converts others with a labelled rate", () => {
    const r = crossStoreReport(
      [fig("a", "eur", 1500), fig("b", "sek", 10_000)],
      opts([rate()])
    )
    expect(r.rows[0].reporting).toEqual({
      comparable: true,
      amount_minor: 1500,
      currency: "eur",
      label: "actual",
      rate: null,
    })
    expect(r.rows[1].reporting).toMatchObject({
      comparable: true,
      amount_minor: 870,
      label: "simulated",
      rate: { version: "sim-1", source: "simulation-fixed" },
    })
    expect(r.total).toEqual({
      amount_minor: 2370,
      currency: "eur",
      order_count: 4,
      stores: 2,
      label: "simulated",
    })
    const live = crossStoreReport(
      [fig("b", "sek", 10_000)],
      opts([rate({ source: "ecb" })])
    )
    expect(live.rows[0].reporting).toMatchObject({ label: "estimated" })
  })

  for (const [field, conflict] of [
    ["amount", { rate_ppm: 88_000 }],
    ["source", { source: "ecb" }],
  ] as const) {
    const first = rate({ version: "v2" })
    const tied = rate({
      version: "v02",
      observed_at: "2026-12-11T12:00:00+01:00",
      ...conflict,
    })
    const older = rate({ observed_at: "2026-12-11T10:00:00Z" })
    const gbp = rate({
      base: "gbp",
      source: "ecb",
      version: "gb-1",
      rate_ppm: 1_200_000,
    })
    it.each([
      [first, tied],
      [tied, first],
    ])(
      `excludes only the pair with conflicting ${field} (order %#)`,
      (a, b) => {
        const r = crossStoreReport(
          [fig("a", "eur", 100), fig("b", "sek", 10_000), fig("c", "gbp", 200)],
          opts([a, b, older, gbp])
        )
        expect(r.rows[1].reporting).toEqual({
          comparable: false,
          label: "unknown",
          reason: "rate_missing",
        })
        expect(r.excluded_store_ids).toEqual(["b"])
        expect(r.rows[0].reporting).toMatchObject({
          amount_minor: 100,
          label: "actual",
          rate: null,
        })
        expect(r.rows[2].reporting).toMatchObject({
          amount_minor: 240,
          label: "estimated",
          rate: {
            source: "ecb",
            version: "gb-1",
            rate_ppm: 1_200_000,
            rounding: "round_half_up",
          },
        })
        expect(r.total).toEqual({
          amount_minor: 340,
          currency: "eur",
          stores: 2,
          order_count: 4,
          label: "estimated",
        })
      }
    )
  }

  it("never substitutes a stale or missing rate; such stores leave the total", () => {
    const stale = crossStoreReport(
      [fig("a", "eur", 100), fig("b", "sek", 100)],
      opts([rate({ observed_at: "2026-12-01T00:00:00.000Z" })])
    )
    expect(stale.rows[1].reporting).toEqual({
      comparable: false,
      label: "unknown",
      reason: "rate_stale",
    })
    expect(stale.excluded_store_ids).toEqual(["b"])
    expect(stale.total).toMatchObject({
      amount_minor: 100,
      stores: 1,
      label: "actual",
    })
    const missing = crossStoreReport([fig("b", "sek", 100)], opts())
    expect(missing.rows[0].reporting).toMatchObject({ reason: "rate_missing" })
    expect(missing.total).toMatchObject({
      amount_minor: 0,
      stores: 0,
      label: "unknown",
    })
    const unsupported = crossStoreReport([fig("c", "usd", 100)], opts())
    expect(unsupported.rows[0].reporting).toMatchObject({
      reason: "unsupported_currency",
    })
  })

  it("takes the weakest label and refuses bad input", () => {
    const r = crossStoreReport(
      [fig("a", "eur", 1, "incomplete"), fig("b", "eur", 1)],
      opts()
    )
    expect(r.total.label).toBe("incomplete")
    expect(
      code(() => crossStoreReport([], { ...opts(), reporting_currency: "usd" }))
    ).toBe("invalid_request")
    expect(code(() => crossStoreReport([fig("a", "eur", 1.5)], opts()))).toBe(
      "invalid_figure"
    )
    expect(
      code(() =>
        crossStoreReport(
          [fig("a", "eur", Number.MAX_SAFE_INTEGER), fig("b", "eur", 1)],
          opts()
        )
      )
    ).toBe("total_overflow")
  })

  it("sums exactly what it was given (property)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 1e9 }), { maxLength: 10 }),
        (amounts) => {
          const r = crossStoreReport(
            amounts.map((a, i) => fig(`s${i}`, "eur", a)),
            opts()
          )
          expect(r.total.amount_minor).toBe(amounts.reduce((s, a) => s + a, 0))
        }
      )
    )
  })
})

describe("medusaAmountToMinor", () => {
  it("round-trips integer cents exactly (property)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e13 }), (cents) => {
        const major = `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`
        expect(medusaAmountToMinor(major, "eur")).toBe(cents)
        expect(medusaAmountToMinor({ value: major }, "eur")).toBe(cents)
      })
    )
  })

  it("refuses inexact, negative, unsupported and malformed amounts", () => {
    expect(medusaAmountToMinor(10.5, "eur")).toBe(1050)
    expect(medusaAmountToMinor({ numeric: 3 }, "eur")).toBe(300)
    expect(medusaAmountToMinor(12, "jpy")).toBe(12)
    expect(medusaAmountToMinor("1.005", "eur")).toBeNull()
    expect(medusaAmountToMinor("1.5", "jpy")).toBeNull()
    expect(medusaAmountToMinor("-1", "eur")).toBeNull()
    expect(medusaAmountToMinor("1e3", "eur")).toBeNull()
    expect(medusaAmountToMinor(Infinity, "eur")).toBeNull()
    expect(medusaAmountToMinor({}, "eur")).toBeNull()
    expect(medusaAmountToMinor(null, "eur")).toBeNull()
    expect(medusaAmountToMinor("1", "usd")).toBeNull()
    expect(medusaAmountToMinor("999999999999999", "eur")).toBeNull()
  })
})
