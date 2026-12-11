import { checkExpiry, type ExpiryDeps } from "../../expiry/check"
import { evaluate } from "../run"
import { buildInputs } from "../inputs"
import type { RawPrice, RawValidation, StoreContext } from "../ports"
import { readEligibility, runValidation } from "../run"
import {
  FakeWorld,
  STORE_DE,
  STORE_NL,
  price,
  storePrice,
  validRaw,
  withStorePrice,
} from "./fakes"

/**
 * Validation per store (product-lifecycle.md section 7.2, AG-007-04): the
 * store's own list decides, other stores never interfere, and eligibility is
 * per link and store.
 */

const LINK = "splink_1"
const ACTOR = { actor_type: "admin" as const, actor_id: "user_1" }
const SYSTEM = { actor_type: "system" as const, actor_id: "validation-expiry" }

/** Both stores priced; the base price stays as in `validRaw`. */
function twoStores(nl = 48.4, de = 60.5): RawValidation {
  const raw = validRaw()
  withStorePrice(raw, STORE_NL, nl)
  withStorePrice(raw, STORE_DE, de)
  return raw
}

const inputsFor = (raw: RawValidation, store: StoreContext | null) =>
  buildInputs({ ...raw, store }, [])

const statusOf = (raw: RawValidation, store: StoreContext, check: string) =>
  evaluate(inputsFor(raw, store)).results.find((r) => r.check_id === check)
    ?.status

const addToVariant = (raw: RawValidation, p: RawPrice, n = 0) =>
  raw.product!.variants[n].prices.push(p)

describe("store prices (section 7.2)", () => {
  it("uses each store's own price for its market only, never the base price", () => {
    const raw = twoStores()
    expect(inputsFor(raw, STORE_NL)).toMatchObject({
      store_id: STORE_NL.id,
      markets: ["nl"],
      prices: [
        {
          variant_id: "variant_1",
          market: "nl",
          price: { currency: "EUR", amount_minor: "4840" },
          includes_vat: true,
        },
        { variant_id: "variant_2", market: "nl" },
      ],
    })
    const de = inputsFor(raw, STORE_DE)
    expect(de.prices.map((p) => [p.market, p.price.amount_minor])).toEqual([
      ["de", "6050"],
      ["de", "6050"],
    ])
    expect(de.cost_inputs.every((c) => c.market === "de")).toBe(true)
    expect(de.shipping_options.map((o) => o.market)).toEqual(["de"])
    expect(statusOf(raw, STORE_NL, "market.prices")).toBe("passed")
    expect(statusOf(raw, STORE_DE, "commercial.margin")).toBe(
      "passed_with_warnings"
    )
  })

  it("has no price where the store has none: no fallback to the base price", () => {
    const raw = validRaw()
    withStorePrice(raw, STORE_NL, 48.4)
    expect(inputsFor(raw, STORE_DE).prices).toEqual([])
    expect(statusOf(raw, STORE_DE, "market.prices")).toBe("blocked")
    expect(statusOf(raw, STORE_DE, "commercial.margin")).toBe("blocked")
  })

  it("prefers the store's region row over its row for every region", () => {
    const raw = validRaw()
    withStorePrice(raw, STORE_NL, 48.4)
    for (const v of raw.product!.variants)
      v.prices.push(
        storePrice(STORE_NL, 50, {
          rules_count: 1,
          rules: [{ attribute: "region_id", operator: "eq", value: "reg_nl" }],
        })
      )
    raw.calculated = raw.calculated!.map((c) => ({ ...c, amount: 50 }))
    expect(inputsFor(raw, STORE_NL).prices[0].price.amount_minor).toBe("5000")
  })

  it("blocks when Medusa calculates another price for the store's channel", () => {
    for (const change of [
      (raw: RawValidation) => (raw.calculated = []),
      (raw: RawValidation) => (raw.calculated![0].amount = 39.95),
      (raw: RawValidation) => (raw.calculated![0].price_list_id = null),
      (raw: RawValidation) => (raw.calculated![0].currency_code = "usd"),
    ]) {
      const raw = twoStores()
      change(raw)
      const i = inputsFor(raw, STORE_NL)
      expect(i.prices.map((p) => p.variant_id)).not.toContain("variant_1")
      expect(statusOf(raw, STORE_NL, "market.prices")).toBe("blocked")
    }
  })

  const list = (
    id: string,
    patch: Partial<NonNullable<RawPrice["price_list"]>> = {}
  ): Partial<RawPrice> => ({
    price_list_id: id,
    price_list: {
      type: "override",
      status: "active",
      starts_at: null,
      ends_at: null,
      rules_count: 1,
      rules: [{ attribute: "sales_channel_id", values: ["sc_nl"] }],
      ...patch,
    },
  })

  it.each<[string, (raw: RawValidation) => void]>([
    [
      "a second list on the same channel",
      (raw) => addToVariant(raw, price(40, list("plist_other"))),
    ],
    [
      "a sale list for every channel",
      (raw) =>
        addToVariant(
          raw,
          price(
            40,
            list("plist_sale", { type: "sale", rules_count: 0, rules: [] })
          )
        ),
    ],
    [
      "a customer group list",
      (raw) =>
        addToVariant(
          raw,
          price(
            40,
            list("plist_group", {
              rules: [{ attribute: "customer.groups.id", values: ["cg_1"] }],
            })
          )
        ),
    ],
    [
      "a quantity tier in the store's own list",
      (raw) => addToVariant(raw, storePrice(STORE_NL, 40, { min_quantity: 2 })),
    ],
    [
      "another rule on a row of the store's own list",
      (raw) =>
        addToVariant(
          raw,
          storePrice(STORE_NL, 40, {
            rules_count: 1,
            rules: [{ attribute: "customer_id", operator: "eq", value: "c" }],
          })
        ),
    ],
    [
      "the store's own list turned into a sale list",
      (raw) => {
        for (const p of raw.product!.variants[0].prices)
          if (p.price_list_id === "plist_nl") p.price_list!.type = "sale"
      },
    ],
    [
      "a second rule on the store's own list",
      (raw) => {
        for (const p of raw.product!.variants[0].prices)
          if (p.price_list_id === "plist_nl") {
            p.price_list!.rules_count = 2
            p.price_list!.rules.push({ attribute: "region_id", values: ["x"] })
          }
      },
    ],
    [
      "a quantity tier on the base price",
      (raw) => addToVariant(raw, price(40, { min_quantity: 5 })),
    ],
  ])("blocks %s", (_name, change) => {
    const raw = twoStores()
    change(raw)
    const i = inputsFor(raw, STORE_NL)
    expect(i.prices.map((p) => p.variant_id)).toEqual(["variant_2"])
    expect(statusOf(raw, STORE_NL, "commercial.margin")).toBe("blocked")
    expect(i.price_hash).not.toBe(inputsFor(twoStores(), STORE_NL).price_hash)
  })

  it("blocks an automatic promotion in every store", () => {
    const raw = twoStores()
    raw.promotions = [
      {
        id: "promo_1",
        status: "active",
        target_type: "order",
        campaign_ends_at: null,
        target_rules: [],
      },
    ]
    for (const store of [STORE_NL, STORE_DE])
      expect(statusOf(raw, store, "commercial.no_promotion")).toBe("blocked")
  })

  it("ignores another store's list, a draft or ended list and the base price", () => {
    const base = twoStores()
    const raw = twoStores(48.4, 99)
    addToVariant(raw, price(1, list("plist_x", { status: "draft" })))
    addToVariant(
      raw,
      price(1, list("plist_y", { ends_at: new Date("2026-01-01") }))
    )
    for (const v of raw.product!.variants) v.prices[0] = price(1)
    const nl = inputsFor(raw, STORE_NL)
    expect(nl.prices.map((p) => p.price.amount_minor)).toEqual(["4840", "4840"])
    expect(statusOf(raw, STORE_NL, "commercial.margin")).toBe(
      "passed_with_warnings"
    )
    // Only the draft and ended rows on the store's channel are in its hash.
    const onlyOtherStore = twoStores(48.4, 99)
    expect(inputsFor(onlyOtherStore, STORE_NL).price_hash).toBe(
      inputsFor(base, STORE_NL).price_hash
    )
  })

  it("hashes store, market, variant, amount and VAT basis", () => {
    const raw = twoStores()
    const nl = inputsFor(raw, STORE_NL).price_hash
    const de = inputsFor(raw, STORE_DE).price_hash
    const none = inputsFor(raw, null).price_hash
    expect(new Set([nl, de, none]).size).toBe(3)
    // A price change in DE changes only DE.
    const changed = twoStores(48.4, 61)
    expect(inputsFor(changed, STORE_NL).price_hash).toBe(nl)
    expect(inputsFor(changed, STORE_DE).price_hash).not.toBe(de)
    // The base price is not a store price.
    const base = twoStores()
    for (const v of base.product!.variants) v.prices[0] = price(10)
    expect(inputsFor(base, STORE_NL).price_hash).toBe(nl)
    // Another VAT basis changes the hash.
    const vat = twoStores()
    vat.price_preferences[0].is_tax_inclusive = false
    vat.price_preferences = vat.price_preferences.slice(0, 1)
    expect(inputsFor(vat, STORE_NL).price_hash).not.toBe(nl)
  })

  it("fails the margin in one store only", () => {
    const raw = twoStores(48.4, 25)
    expect(statusOf(raw, STORE_NL, "commercial.margin")).toBe(
      "passed_with_warnings"
    )
    expect(statusOf(raw, STORE_DE, "commercial.margin")).toBe("failed")
  })
})

describe("runs and eligibility per store", () => {
  let w: FakeWorld
  beforeEach(() => {
    w = new FakeWorld()
    w.raw = twoStores()
  })
  const run = (store: string | null) =>
    runValidation(w.deps, LINK, ACTOR, store)
  const read = (store: string | null) => readEligibility(w.deps, LINK, store)
  const expiryDeps = (): ExpiryDeps => ({
    ...w.deps,
    store: {
      latestFinishedRun: w.deps.store.latestFinishedRun,
      latestFinishedRunsByStore: w.deps.store.latestFinishedRunsByStore,
      expireRun: async (id: string, reason: string) => {
        const r = w.runs.find((x) => x.id === id)!
        Object.assign(r, {
          expired_at: new Date(),
          expired_reason: reason,
          effective_status: "expired",
        })
        return true
      },
    },
  })

  it("refuses an unknown store (404) and one failing its setup check (409)", async () => {
    await expect(run("acstore_nope")).rejects.toMatchObject({
      code: "store_not_found",
      status: 404,
    })
    w.misconfigured.add(STORE_NL.id)
    await expect(run(STORE_NL.id)).rejects.toMatchObject({
      code: "store_misconfigured",
      status: 409,
    })
    expect(w.runs).toEqual([])
    expect(w.locks.size).toBe(0)
    await expect(read("acstore_nope")).rejects.toMatchObject({ status: 404 })
  })

  it("stores the store on the run and reads eligibility per store", async () => {
    const r = await run(STORE_NL.id)
    expect(r).toMatchObject({
      eligible: true,
      transition: { from: 4, to: 5 },
      run: { store_id: STORE_NL.id },
    })
    expect(await read(STORE_NL.id)).toMatchObject({
      store_id: STORE_NL.id,
      eligible: true,
      reasons: [],
    })
    expect(await read(STORE_DE.id)).toMatchObject({
      eligible: false,
      reasons: ["no_finished_run"],
      rerun_required: false,
    })
    expect(await read(null)).toMatchObject({
      store_id: null,
      eligible: false,
      reasons: ["store_required", "no_finished_run"],
    })
  })

  it("makes a run without a store eligible for no store and never moves the state", async () => {
    // Without store lists the PROMPT-006 inputs pass on the base price.
    w.raw = validRaw()
    const r = await run(null)
    expect(r).toMatchObject({
      eligible: false,
      passed: true,
      transition: null,
      run: { store_id: null },
    })
    expect(w.state).toBe(4)
    expect((await read(STORE_NL.id)).reasons).toEqual(["no_finished_run"])
    expect((await read(null)).reasons).toEqual(["store_required"])
  })

  it("stays in state 5 while another store's latest run passes", async () => {
    await run(STORE_NL.id)
    w.raw = twoStores(48.4, 25)
    const de = await run(STORE_DE.id)
    expect(de).toMatchObject({ eligible: false, transition: null })
    expect(de.run.status).toBe("failed")
    expect(w.state).toBe(5)
    expect((await read(STORE_NL.id)).eligible).toBe(true)
    expect((await read(STORE_DE.id)).reasons).toEqual(["run_failed"])

    w.raw = twoStores(25, 25)
    const nl = await run(STORE_NL.id)
    expect(nl.transition).toEqual({ from: 5, to: 3 })
  })

  it("expires only the store whose price changed", async () => {
    await run(STORE_NL.id)
    await run(STORE_DE.id)
    w.raw = twoStores(48.4, 61)
    expect((await read(STORE_NL.id)).eligible).toBe(true)
    expect(await read(STORE_DE.id)).toMatchObject({
      eligible: false,
      reasons: ["prices_changed"],
      rerun_required: false,
    })
    const r = await checkExpiry(expiryDeps(), LINK, { actor: SYSTEM })
    expect(r).toMatchObject({
      outcome: "expired",
      reasons: ["prices_changed"],
      transition: null,
    })
    expect(r.runs).toEqual([
      { run_id: "vrun_2", store_id: STORE_DE.id, reasons: ["prices_changed"] },
      { run_id: "vrun_1", store_id: STORE_NL.id, reasons: [] },
    ])
    expect(w.state).toBe(5)

    // Then NL changes too: no store is eligible, so 5 -> 3.
    w.raw = twoStores(49, 61)
    const last = await checkExpiry(expiryDeps(), LINK, { actor: SYSTEM })
    expect(last).toMatchObject({
      reasons: ["prices_changed"],
      transition: { from: 5, to: 3 },
    })
    expect(w.state).toBe(3)
  })

  it("expires a run whose store no longer exists", async () => {
    await run(STORE_NL.id)
    w.stores.delete(STORE_NL.id)
    const r = await checkExpiry(expiryDeps(), LINK, { actor: SYSTEM })
    expect(r).toMatchObject({
      reasons: ["store_deleted"],
      transition: { from: 5, to: 3 },
    })
  })

  it("does not count a passing run without a store for the state", async () => {
    await run(null)
    w.state = 5
    const r = await checkExpiry(expiryDeps(), LINK, { actor: SYSTEM })
    expect(r).toMatchObject({
      outcome: "repaired",
      reasons: [],
      transition: { from: 5, to: 3 },
    })
  })
})
