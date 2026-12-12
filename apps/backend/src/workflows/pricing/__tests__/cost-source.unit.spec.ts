import { recommendPrice } from "../../../lib/pricing/recommend"
import { PRICING_MODULE } from "../../../modules/pricing"
import type { CostProfile } from "../../../modules/pricing/service"
import { SUPPLIER_MODULE } from "../../../modules/supplier"
import { SUPPLIER_OFFER_MODULE } from "../../../modules/supplier-offer"
import {
  COST_SOURCE_KEY,
  MedusaCostSource,
  buildInputs,
  pickOffer,
  resolveCostSource,
  type OfferRow,
} from "../cost-source"
import { NOW, inputs } from "./fixtures"

/** Synthetic offers and profiles (FIXTURE). */
const store = { id: "acstore_a", market: "nl", currency: "eur" }
const offer = (over: Partial<OfferRow> = {}): OfferRow => ({
  id: "soffer_1",
  variant_id: "variant_1",
  cost_currency: "eur",
  cost_amount_minor: "800",
  cost_includes_vat: false,
  cost_observed_at: NOW.toISOString(),
  cost_status: "valid",
  ...over,
})
const profile = (over: Partial<CostProfile> = {}): CostProfile => ({
  id: "pcprof_1",
  store_id: "acstore_a",
  market: "nl",
  currency: "eur",
  rule_set: inputs().rule_set,
  components: {
    supplier_shipping: { amount_minor: 300, class: "known" },
    packaging: { amount_minor: 0, class: "estimated" },
  },
  fee_schedule: { fee_bp: 150, fee_fixed_minor: 25, class: "known" },
  entered_by: "user_1",
  entered_at: NOW,
  ...over,
})

function codeOf(f: () => unknown) {
  try {
    f()
  } catch (e) {
    return (e as { code: string; status: number }).code
  }
  throw new Error("did not throw")
}

describe("pickOffer", () => {
  it("takes the only offer of the variant, or the named one", () => {
    const other = offer({ id: "soffer_x", variant_id: "variant_2" })
    expect(pickOffer([offer(), other], "variant_1", undefined).id).toBe(
      "soffer_1"
    )
    const two = [offer(), offer({ id: "soffer_2" })]
    expect(pickOffer(two, "variant_1", "soffer_2").id).toBe("soffer_2")
  })

  it("refuses no offer, several offers and an offer of another variant", () => {
    expect(codeOf(() => pickOffer([], "variant_1", undefined))).toBe(
      "cost_data_missing"
    )
    expect(
      codeOf(() =>
        pickOffer([offer(), offer({ id: "soffer_2" })], "variant_1", undefined)
      )
    ).toBe("cost_source_ambiguous")
    expect(
      codeOf(() =>
        pickOffer(
          [offer({ id: "soffer_x", variant_id: "variant_2" })],
          "variant_1",
          "soffer_x"
        )
      )
    ).toBe("offer_not_found")
  })
})

describe("buildInputs", () => {
  it("builds cost-v1 from the offer and the profile, with references", () => {
    const d = buildInputs(store, "variant_1", offer(), profile())
    expect(d.cost_observed_at).toEqual(NOW)
    const c = d.inputs.cost_model.components
    expect(c.supplier_cost).toEqual({
      amount_minor: 800,
      currency: "eur",
      class: "known",
      source_ref: "supplier_offer:soffer_1",
    })
    expect(c.supplier_shipping).toMatchObject({
      amount_minor: 300,
      source_ref: "pricing_cost_profile:pcprof_1#supplier_shipping",
    })
    expect(c.return_allowance).toEqual({
      amount_minor: null,
      currency: "eur",
      class: "missing",
      source_ref: null,
    })
    expect(c.fx_cost.amount_minor).toBe(0)
    expect(d.inputs.evidence).toEqual({
      vat_bp: 2100,
      vat_basis: "test_configuration",
      fee_schedule: profile().fee_schedule,
      competitor: { status: "unavailable" },
      demand: { status: "unavailable" },
    })
    expect(d.inputs.sources).toEqual({
      supplier_offer_id: "soffer_1",
      cost_profile_id: "pcprof_1",
    })
    expect(d.inputs.rule_set).toEqual(profile().rule_set)
    // The derived model is one recommend-v1 can price.
    const rec = recommendPrice(d.inputs.cost_model, 2500, d.inputs.rule_set, {
      ...d.inputs.evidence,
      now: NOW.toISOString(),
      last_change_at: null,
    })
    expect(rec.current_margin_bp).not.toBeNull()
    expect(
      buildInputs({ ...store, market: "de" }, "variant_1", offer(), {
        ...profile(),
        market: "de",
      }).inputs.evidence.vat_bp
    ).toBe(1900)
  })

  it.each([
    ["no profile", {}, null, "cost_profile_missing"],
    [
      "profile of another currency",
      {},
      { currency: "gbp" },
      "cost_profile_mismatch",
    ],
    [
      "profile of another market",
      {},
      { market: "de" },
      "cost_profile_mismatch",
    ],
    ["cost status stale", { cost_status: "stale" }, {}, "cost_data_missing"],
    ["no amount", { cost_amount_minor: null }, {}, "cost_data_missing"],
    ["bad amount", { cost_amount_minor: "-5" }, {}, "cost_data_missing"],
    ["no time", { cost_observed_at: null }, {}, "cost_data_missing"],
    ["bad time", { cost_observed_at: "never" }, {}, "cost_data_missing"],
    ["other currency", { cost_currency: "gbp" }, {}, "cost_currency_mismatch"],
    ["VAT included", { cost_includes_vat: true }, {}, "cost_basis_unsupported"],
    ["VAT unknown", { cost_includes_vat: null }, {}, "cost_basis_unsupported"],
  ])("refuses %s", (_n, o, p, code) => {
    expect(
      codeOf(() =>
        buildInputs(
          store,
          "variant_1",
          offer(o as Partial<OfferRow>),
          p === null ? null : profile(p as Partial<CostProfile>)
        )
      )
    ).toBe(code)
  })

  it("refuses a market without a VAT rate", () => {
    const s = { ...store, market: "be" }
    expect(
      codeOf(() =>
        buildInputs(s, "variant_1", offer(), profile({ market: "be" }))
      )
    ).toBe("vat_unknown")
  })
})

describe("MedusaCostSource", () => {
  it("reads the variant's offers and the newest profile", async () => {
    const calls: unknown[] = []
    const registry: Record<string, unknown> = {
      [SUPPLIER_OFFER_MODULE]: {
        async listSupplierOffers(f: unknown, cfg: unknown) {
          calls.push(f, cfg)
          return [offer()]
        },
      },
      [SUPPLIER_MODULE]: { listSupplierRecords: async () => [] },
      [PRICING_MODULE]: {
        async latestCostProfile(id: string) {
          calls.push(id)
          return profile()
        },
      },
    }
    const c = { resolve: (k: string) => registry[k] }
    const d = await new MedusaCostSource(c).derive(
      store,
      "variant_1",
      undefined
    )
    expect(d.inputs.sources?.supplier_offer_id).toBe("soffer_1")
    expect(calls).toEqual([
      { variant_id: "variant_1" },
      { take: 50, skip: 0, order: { id: "ASC" } },
      "acstore_a",
    ])
  })

  it("pages beyond 50 offers and ignores offers of inactive suppliers (IR-W2-16 F9)", async () => {
    // 20 suppliers (more than Medusa's default page of 15); the disabled one
    // is the last, so an unpaged read would miss it.
    const suppliers = Array.from({ length: 20 }, (_, i) => ({
      id: `sup_${i}`,
      status: i === 19 ? "disabled" : "active",
    }))
    const many = Array.from({ length: 60 }, (_, i) =>
      offer({
        id: `soffer_${String(i).padStart(3, "0")}`,
        supplier_id: i === 59 ? "sup_19" : `sup_${i % 19}`,
      })
    )
    const registry: Record<string, unknown> = {
      [SUPPLIER_OFFER_MODULE]: {
        async listSupplierOffers(
          _f: unknown,
          cfg: { skip: number; take: number }
        ) {
          return many.slice(cfg.skip, cfg.skip + cfg.take)
        },
      },
      [SUPPLIER_MODULE]: {
        // Like Medusa's generated list: 15 rows unless `take` says otherwise.
        async listSupplierRecords(
          f: { id: string[] },
          cfg: { take?: number | null; skip?: number }
        ) {
          const rows = suppliers.filter((x) => f.id.includes(x.id))
          const skip = cfg.skip ?? 0
          const take = cfg.take === null ? rows.length : (cfg.take ?? 15)
          return rows.slice(skip, skip + take)
        },
      },
      [PRICING_MODULE]: { latestCostProfile: async () => profile() },
    }
    const src = new MedusaCostSource({ resolve: (k: string) => registry[k] })
    const d = await src.derive(store, "variant_1", "soffer_055")
    expect(d.inputs.sources?.supplier_offer_id).toBe("soffer_055")
    await expect(
      src.derive(store, "variant_1", "soffer_059")
    ).rejects.toMatchObject({ code: "offer_not_found", status: 404 })
  })

  it("fails closed (409) when the supplier module is unavailable", async () => {
    const registry: Record<string, unknown> = {
      [SUPPLIER_OFFER_MODULE]: { listSupplierOffers: async () => [offer()] },
      [PRICING_MODULE]: { latestCostProfile: async () => profile() },
    }
    // offer() has no supplier_id: give it one so the check is needed
    registry[SUPPLIER_OFFER_MODULE] = {
      listSupplierOffers: async () => [offer({ supplier_id: "sup_1" })],
    }
    await expect(
      new MedusaCostSource({
        resolve: (k: string) => registry[k],
      }).derive(store, "variant_1", undefined)
    ).rejects.toMatchObject({ code: "supplier_check_unavailable", status: 409 })
  })

  it("resolves a bound source, else Medusa's", () => {
    const bound = { derive: async () => ({}) as never }
    expect(resolveCostSource({ resolve: () => bound })).toBe(bound)
    expect(
      resolveCostSource({
        resolve: (k: string) => {
          if (k === COST_SOURCE_KEY) throw new Error("not registered")
        },
      })
    ).toBeInstanceOf(MedusaCostSource)
  })
})
