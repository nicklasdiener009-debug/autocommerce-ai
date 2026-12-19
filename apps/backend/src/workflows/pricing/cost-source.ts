import {
  COST_COMPONENT_KEYS,
  COST_MODEL_VERSION,
  type CostComponent,
  type CostModel,
} from "../../lib/pricing/cost-model"
import { VAT_BP } from "../../lib/validation/commercial/constants"
import { SUPPLIER_MODULE } from "../../modules/supplier"
import { SUPPLIER_OFFER_MODULE } from "../../modules/supplier-offer"
import { PricingError } from "../../modules/pricing/errors"
import {
  PROFILE_COMPONENT_KEYS,
  type ProfileComponentKey,
  type ProposalInputs,
} from "../../modules/pricing/rules"
import type { CostProfile } from "../../modules/pricing/service"
import { pricingService, type Resolver, type StoreRef } from "./store-prices"

/**
 * Server-side proposal inputs (SEC-W2-01). A proposal request never supplies
 * the cost model, rule set, evidence or cost time: they come from
 *  - the supplier offer of the variant (supplier cost and its observation
 *    time, read-only through the supplier_offer module), and
 *  - the store's newest cost profile in this module (rule set, the other cost
 *    components, the payment fee schedule), and
 *  - the D-021 test VAT of the market (TEST CONFIGURATION).
 * Competitor and demand evidence stay `unavailable` (no authorised source).
 */
export type DerivedInputs = {
  inputs: ProposalInputs
  cost_observed_at: Date
}

export interface CostSource {
  derive(
    store: StoreRef,
    variant_id: string,
    supplier_offer_id: string | undefined
  ): Promise<DerivedInputs>
}

/** The offer fields this module reads (supplier-pipeline.md section 9). */
export type OfferRow = {
  id: string
  supplier_id?: string | null
  variant_id: string | null
  cost_currency: string | null
  cost_amount_minor: string | null
  cost_includes_vat: boolean | null
  cost_observed_at: Date | string | null
  cost_status: string | null
}

const fail = (
  code: string,
  status: ConstructorParameters<typeof PricingError>[1],
  message: string,
  details?: Record<string, unknown>
) => new PricingError(code, status, message, details)

/** Picks the offer: the named one, else the variant's only offer. */
export function pickOffer(
  offers: OfferRow[],
  variant_id: string,
  supplier_offer_id: string | undefined
): OfferRow {
  const own = offers.filter((o) => o.variant_id === variant_id)
  if (supplier_offer_id !== undefined) {
    const o = own.find((x) => x.id === supplier_offer_id)
    if (!o)
      throw fail(
        "offer_not_found",
        404,
        "the variant has no supplier offer with this id"
      )
    return o
  }
  if (own.length === 0)
    throw fail(
      "cost_data_missing",
      409,
      "the variant has no supplier offer with a cost"
    )
  if (own.length > 1)
    throw fail(
      "cost_source_ambiguous",
      409,
      "the variant has several supplier offers; name supplier_offer_id",
      { supplier_offer_ids: own.map((o) => o.id).sort() }
    )
  return own[0]
}

/** Builds the inputs from one offer and one profile, or throws a 409. */
export function buildInputs(
  store: StoreRef,
  variant_id: string,
  offer: OfferRow,
  profile: CostProfile | null
): DerivedInputs {
  if (!profile)
    throw fail(
      "cost_profile_missing",
      409,
      "the store has no pricing cost profile"
    )
  if (profile.currency !== store.currency || profile.market !== store.market)
    throw fail(
      "cost_profile_mismatch",
      409,
      "the cost profile was entered for another currency or market"
    )
  const amount = offer.cost_amount_minor
  const observed = offer.cost_observed_at
    ? new Date(offer.cost_observed_at)
    : null
  if (
    offer.cost_status !== "valid" ||
    amount === null ||
    !/^\d{1,15}$/.test(amount) ||
    observed === null ||
    Number.isNaN(observed.getTime())
  )
    throw fail(
      "cost_data_missing",
      409,
      "the supplier offer has no valid cost",
      { supplier_offer_id: offer.id, cost_status: offer.cost_status }
    )
  if (offer.cost_currency !== store.currency)
    throw fail(
      "cost_currency_mismatch",
      409,
      "the supplier cost is in another currency than the store",
      { supplier_offer_id: offer.id }
    )
  if (offer.cost_includes_vat !== false)
    throw fail(
      "cost_basis_unsupported",
      409,
      "the supplier cost must be stated without VAT",
      { supplier_offer_id: offer.id }
    )
  const vat = (VAT_BP as Record<string, bigint>)[store.market]
  if (vat === undefined)
    throw fail("vat_unknown", 409, "no VAT rate is configured for the market")

  const ref = `pricing_cost_profile:${profile.id}`
  const comp = (
    amount_minor: number | null,
    cls: CostComponent["class"],
    source_ref: string | null
  ): CostComponent => ({
    amount_minor,
    currency: store.currency as CostComponent["currency"],
    class: amount_minor === null ? "missing" : cls,
    source_ref: amount_minor === null ? null : source_ref,
  })
  const components = Object.fromEntries(
    COST_COMPONENT_KEYS.map((k) => {
      if (k === "supplier_cost")
        return [k, comp(Number(amount), "known", `supplier_offer:${offer.id}`)]
      // Same currency: no conversion, so no FX cost.
      if (k === "fx_cost") return [k, comp(0, "known", "same_currency")]
      // recommend-v1 recomputes the fee from the fee schedule at every price
      // and does not use this component; 0 keeps the model complete.
      if (k === "payment_fee")
        return [k, comp(0, "estimated", `${ref}#fee_schedule`)]
      const c = (PROFILE_COMPONENT_KEYS as readonly string[]).includes(k)
        ? profile.components[k as ProfileComponentKey]
        : undefined
      return [
        k,
        c
          ? comp(c.amount_minor, c.class, `${ref}#${k}`)
          : comp(null, "missing", null),
      ]
    })
  ) as CostModel["components"]

  return {
    cost_observed_at: observed,
    inputs: {
      cost_model: {
        version: COST_MODEL_VERSION,
        variant_id,
        store_id: store.id,
        market: store.market,
        currency: store.currency as CostModel["currency"],
        components,
      },
      rule_set: profile.rule_set,
      evidence: {
        vat_bp: Number(vat),
        vat_basis: "test_configuration",
        fee_schedule: profile.fee_schedule,
        competitor: { status: "unavailable" },
        demand: { status: "unavailable" },
      },
      exchange_rate: null,
      exchange_rate_max_age_s: 0,
      sources: { supplier_offer_id: offer.id, cost_profile_id: profile.id },
    },
  }
}

/**
 * B140-08: the ref a line is judged with when it is sold outside a store
 * channel and no store sells its variant. No cost profile can belong to it:
 * the Medusa source refuses it before any read (`no_store_cost_data`), so
 * such a line is a `cost_data_missing` breach. Only a cost source bound for
 * tests (COST_SOURCE_KEY) can answer it.
 */
export const NO_STORE_REF: StoreRef = Object.freeze({
  id: "none:no_store_channel",
  market: "nl",
  currency: "eur",
})

/** Medusa implementation: supplier_offer module (read only) and this module. */
export class MedusaCostSource implements CostSource {
  constructor(private readonly container: Resolver) {}

  /**
   * Ids of the offers' suppliers that are registered and not active
   * (disabled, paused, failing, configured). Only those suppliers are read,
   * unpaged (`take: null`, IR-W2-34 F1). It fails closed: when the supplier
   * module cannot be resolved the cost is not trusted (409). An offer whose
   * supplier is not registered is kept (nothing says it is off).
   */
  private async inactiveSupplierIds(rows: OfferRow[]) {
    const ids = [
      ...new Set(
        rows.map((r) => r.supplier_id).filter((x): x is string => !!x)
      ),
    ]
    if (ids.length === 0) return new Set<string>()
    let mod:
      | {
          listSupplierRecords(
            f: Record<string, unknown>,
            c: Record<string, unknown>
          ): Promise<{ id: string; status: string }[]>
        }
      | undefined
    try {
      mod = this.container.resolve(SUPPLIER_MODULE) as typeof mod
    } catch {
      mod = undefined
    }
    if (!mod || typeof mod.listSupplierRecords !== "function")
      throw fail(
        "supplier_check_unavailable",
        409,
        "the supplier status cannot be checked"
      )
    const list = await mod.listSupplierRecords({ id: ids }, { take: null })
    return new Set(list.filter((s) => s.status !== "active").map((s) => s.id))
  }

  async derive(
    store: StoreRef,
    variant_id: string,
    supplier_offer_id: string | undefined
  ): Promise<DerivedInputs> {
    if (store.id === NO_STORE_REF.id)
      throw fail(
        "no_store_cost_data",
        409,
        "no store sells this variant, so no cost data applies"
      )
    const offers = this.container.resolve(SUPPLIER_OFFER_MODULE) as {
      listSupplierOffers(
        filter: Record<string, unknown>,
        config: Record<string, unknown>
      ): Promise<OfferRow[]>
    }
    // IR-W2-16 F9: page through all offers of the variant (a named offer is
    // found beyond the first page) and ignore offers of inactive suppliers.
    const PAGE = 50
    const rows: OfferRow[] = []
    for (let skip = 0; ; skip += PAGE) {
      const page = await offers.listSupplierOffers(
        { variant_id },
        { take: PAGE, skip, order: { id: "ASC" } }
      )
      rows.push(...page)
      if (page.length < PAGE) break
    }
    const inactive = await this.inactiveSupplierIds(rows)
    const offer = pickOffer(
      rows.filter((o) => !inactive?.has(o.supplier_id ?? "")),
      variant_id,
      supplier_offer_id
    )
    const profile = await pricingService(this.container).latestCostProfile(
      store.id
    )
    return buildInputs(store, variant_id, offer, profile)
  }
}

/** Container key a test may bind a cost source to; otherwise Medusa's. */
export const COST_SOURCE_KEY = "pricing_cost_source"

export function resolveCostSource(container: Resolver): CostSource {
  try {
    const bound = container.resolve(COST_SOURCE_KEY) as CostSource | undefined
    if (bound && typeof bound.derive === "function") return bound
  } catch {
    // not bound: use Medusa
  }
  return new MedusaCostSource(container)
}
