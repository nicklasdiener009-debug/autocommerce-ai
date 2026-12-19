import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  SHIPPING_RATES,
  SHIPPING_TYPE_CODE,
  shippingOptionPrices,
  type ShippingCountry,
} from "./shipping"

/**
 * Shipping setup of a stock location (D-045 rates, carrier-neutral manual
 * provider): the shipping profile, the fulfilment set with one service zone
 * per market, and one "Standard shipping" option per zone. Used by the demo
 * seed and by store provisioning (B169-12), so both make the same rows.
 *
 * Idempotent: every record is looked up by name first and nothing existing is
 * changed, so a second store that shares the location (and its options) and a
 * repeat run create nothing. Shipping in Medusa is reached through the stock
 * location a sales channel is linked to; a store therefore gets shipping by
 * its channel's location having these options.
 */
export const FULFILLMENT_SET_NAME = "Demo shipping NL+DE (test only)"
export const SHIPPING_OPTION_NAME = "Standard shipping"
export const LEGACY_SHIPPING_OPTION_NAME = "Demo shipping (test only)"
export const SHIPPING_PROFILE_NAME = "Demo shipping profile"

export const SHIPPING_ZONES: Record<ShippingCountry, string> = {
  nl: "Nederland (test)",
  de: "Deutschland (test)",
}

/** Markets that have a rate decision (D-045); others stay unprovisioned. */
export const SHIPPING_COUNTRIES = Object.keys(
  SHIPPING_RATES
) as ShippingCountry[]

export type ShippingProvisionResult = {
  profile_id: string
  /** Countries that have an option on the location after the run. */
  ready: ShippingCountry[]
  skipped: { country: string; reason: string }[]
}

export async function ensureLocationShipping(
  container: MedusaContainer,
  opts: {
    location_id: string
    countries: string[]
    region_ids: Record<string, string>
    /** A leftover EUR 0.00 demo option: the seed refuses, provisioning skips and reports. */
    legacy: "throw" | "skip"
    /** Name of a new fulfilment set; the seed's default when absent. */
    set_name?: string
    /** Appended to service zone names: Medusa wants them unique across sets. */
    zone_suffix?: string
    count?: (k: string) => number
  }
): Promise<ShippingProvisionResult> {
  const count = opts.count ?? (() => 0)
  const zoneName = (m: ShippingCountry) =>
    SHIPPING_ZONES[m] + (opts.zone_suffix ?? "")
  const zoneOf = (fset: any, m: ShippingCountry) =>
    fset.service_zones.find((z: any) =>
      (z.geo_zones ?? []).some(
        (g: any) => String(g.country_code).toLowerCase() === m
      )
    )
  const fulfillment = container.resolve(Modules.FULFILLMENT)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const skipped: ShippingProvisionResult["skipped"] = []
  const markets: ShippingCountry[] = []
  for (const c of opts.countries) {
    const code = c.toLowerCase()
    if (!(SHIPPING_COUNTRIES as string[]).includes(code))
      skipped.push({ country: code, reason: "no_rate_decision" })
    else if (!opts.region_ids[code])
      skipped.push({ country: code, reason: "region_missing" })
    else if (!markets.includes(code as ShippingCountry))
      markets.push(code as ShippingCountry)
  }

  const { data: locs } = await query.graph({
    entity: "stock_location",
    fields: [
      "id",
      "fulfillment_providers.id",
      "fulfillment_sets.id",
      "fulfillment_sets.type",
    ],
    filters: { id: opts.location_id },
  })
  const loc = locs[0] as any
  if (
    !loc?.fulfillment_providers?.some((p: any) => p?.id === "manual_manual")
  ) {
    await link.create({
      [Modules.STOCK_LOCATION]: { stock_location_id: opts.location_id },
      [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" },
    })
    count("fulfillment_provider_link")
  }

  let [profile] = await fulfillment.listShippingProfiles({
    name: SHIPPING_PROFILE_NAME,
  })
  if (!profile) {
    const { result } = await createShippingProfilesWorkflow(container).run({
      input: { data: [{ name: SHIPPING_PROFILE_NAME, type: "default" }] },
    })
    profile = result[0]
    count("shipping_profile")
  }

  const withZones = { relations: ["service_zones", "service_zones.geo_zones"] }
  // Medusa links a fulfilment set to exactly one stock location ("Cannot
  // create multiple links"), and a location keeps one shipping set: reuse the
  // location's own set; otherwise the named one (the seed's), otherwise create
  // one named for this location.
  const own = (loc?.fulfillment_sets ?? []).find(
    (fs: any) => fs?.type === "shipping"
  )
  let [fset] = await fulfillment.listFulfillmentSets(
    own ? { id: own.id } : { name: opts.set_name ?? FULFILLMENT_SET_NAME },
    withZones
  )
  if (!fset) {
    fset = await fulfillment.createFulfillmentSets({
      name: opts.set_name ?? FULFILLMENT_SET_NAME,
      type: "shipping",
      service_zones: markets.map((m) => ({
        name: zoneName(m),
        geo_zones: [{ country_code: m, type: "country" as const }],
      })),
    })
    count("fulfillment_set")
  } else {
    for (const m of markets) {
      if (zoneOf(fset, m)) continue
      await fulfillment.createServiceZones({
        name: zoneName(m),
        fulfillment_set_id: fset.id,
        geo_zones: [{ country_code: m, type: "country" as const }],
      })
      count("service_zone")
    }
  }
  fset = (await fulfillment.listFulfillmentSets({ id: fset.id }, withZones))[0]
  if (!loc?.fulfillment_sets?.some((fs: any) => fs?.id === fset.id)) {
    await link.create({
      [Modules.STOCK_LOCATION]: { stock_location_id: opts.location_id },
      [Modules.FULFILLMENT]: { fulfillment_set_id: fset.id },
    })
    count("fulfillment_set_link")
  }

  const ready: ShippingCountry[] = []
  for (const m of markets) {
    const zone = zoneOf(fset, m)
    if (!zone) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `service zone for ${m} missing from ${fset.name}`
      )
    }
    const [option] = await fulfillment.listShippingOptions({
      name: SHIPPING_OPTION_NAME,
      service_zone: { id: zone.id },
    })
    if (option) {
      ready.push(m)
      continue
    }
    const [legacy] = await fulfillment.listShippingOptions({
      name: LEGACY_SHIPPING_OPTION_NAME,
      service_zone: { id: zone.id },
    })
    if (legacy) {
      // An older seed made a EUR 0.00 demo option; the cheapest option wins at
      // checkout, so it would hide the real rate. Do not seed over it.
      if (opts.legacy === "skip") {
        skipped.push({ country: m, reason: "legacy_option_present" })
        continue
      }
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `zone for ${m} still has the legacy "${LEGACY_SHIPPING_OPTION_NAME}" option (EUR 0.00); delete it or reset the database (db:reset), then seed again`
      )
    }
    await createShippingOptionsWorkflow(container).run({
      input: [
        {
          name: SHIPPING_OPTION_NAME,
          price_type: "flat",
          provider_id: "manual_manual",
          service_zone_id: zone.id,
          shipping_profile_id: profile.id,
          type: {
            label: SHIPPING_OPTION_NAME,
            description: "Carrier-neutral, no delivery promise (D-045)",
            code: SHIPPING_TYPE_CODE,
          },
          prices: shippingOptionPrices(m, opts.region_ids[m]),
          rules: [
            { attribute: "enabled_in_store", value: "true", operator: "eq" },
            { attribute: "is_return", value: "false", operator: "eq" },
          ],
        },
      ],
    })
    count("shipping_option")
    ready.push(m)
  }
  return { profile_id: profile.id, ready, skipped }
}
