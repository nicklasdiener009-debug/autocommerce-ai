import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  batchPriceListPricesWorkflow,
  createApiKeysWorkflow,
  createPriceListsWorkflow,
  createSalesChannelsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
} from "@medusajs/medusa/core-flows"
import type { StoreProfile } from "../../lib/launch/types"
import {
  StoreLaunchError,
  invalidRequest,
  priceChanged,
  storeMisconfigured,
} from "./errors"
import {
  CHANNEL_RULE,
  apiKeyTitle,
  evaluateStoreSetup,
  minorToMajorString,
  planPriceWrite,
  priceListTitle,
  ruleValues,
  validateCreateInput,
  toMinorString,
  validatePrices,
  type ExistingListPrice,
  type NormalisedPrice,
  type SetupProblem,
  type StoreSetupSnapshot,
} from "./rules"
import type { AuthContextLike } from "./service"
import type StoreLaunchModuleService from "./service"

/** Registration key of the module (medusa-config, added by the lead). */
export const STORE_LAUNCH_MODULE = "store_launch"

/** Seconds a caller waits for another setup of the same store. */
const LOCK_TIMEOUT_S = 10

export type StoreSetupResult = { store: StoreProfile; created: boolean }
export type StorePricesResult = {
  store: StoreProfile
  created: number
  updated: number
}

const one = <T>(rows: T[], what: string): T | null => {
  if (rows.length > 1)
    throw new StoreLaunchError(
      "store_misconfigured",
      409,
      `several ${what} match this store; resolve it in Medusa first`
    )
  return rows[0] ?? null
}

const busy = () =>
  new StoreLaunchError(
    "store_busy",
    423,
    "another change to this store is in progress"
  )

/**
 * Medusa side of a store (product-lifecycle.md section 7.2). It needs the
 * app container, because it runs core workflows across the sales channel,
 * API key, pricing and stock location modules; the module service holds
 * only this module's tables. Routes (wave 3) build it from `req.scope`.
 *
 * Price lists are created here only, always `override`, `active` and with
 * the single rule `sales_channel_id = [the store's channel]`.
 */
export class StoreSetup {
  constructor(
    private readonly container: MedusaContainer,
    private readonly profiles: StoreLaunchModuleService = container.resolve(
      STORE_LAUNCH_MODULE
    )
  ) {}

  private async locked<T>(key: string, job: () => Promise<T>): Promise<T> {
    const locking = this.container.resolve(Modules.LOCKING)
    let started = false
    try {
      return await locking.execute(
        key,
        async () => {
          started = true
          return job()
        },
        { timeout: LOCK_TIMEOUT_S }
      )
    } catch (e) {
      if (!started) throw busy()
      throw e
    }
  }

  /**
   * Creates or completes a store, keyed by its name (the sales channel
   * name). Every step looks for its record first, so a run that stopped
   * half way is completed, never duplicated. The profile is written last,
   * with the switch off and `restart_required` true.
   */
  async createStore(input: unknown): Promise<StoreSetupResult> {
    const data = validateCreateInput(input)
    return this.locked(`store-launch:create:${data.name}`, async () => {
      const salesChannels = this.container.resolve(Modules.SALES_CHANNEL)
      const apiKeys = this.container.resolve(Modules.API_KEY)
      const pricing = this.container.resolve(Modules.PRICING)

      // 1. Sales channel
      let channel = one(
        await salesChannels.listSalesChannels({ name: data.name }),
        "sales channels"
      )
      if (!channel) {
        const { result } = await createSalesChannelsWorkflow(
          this.container
        ).run({
          input: {
            salesChannelsData: [
              { name: data.name, description: `Storefront ${data.name}` },
            ],
          },
        })
        channel = result[0]
      }

      const existing = await this.profiles.findStoreByChannel(channel.id)
      if (existing) {
        const same =
          existing.market === data.market &&
          existing.storefront_url === data.storefront_url &&
          [...existing.locales].sort().join() === data.locales.join()
        if (!same)
          throw new StoreLaunchError(
            "store_exists",
            409,
            "a store with this name exists with other settings"
          )
        return { store: existing, created: false }
      }

      // 2. Publishable key, linked to this channel only
      let key = one(
        (
          await apiKeys.listApiKeys({
            title: apiKeyTitle(data.name),
            type: "publishable",
          })
        ).filter((k: any) => !k.revoked_at),
        "publishable keys"
      )
      if (!key) {
        const { result } = await createApiKeysWorkflow(this.container).run({
          input: {
            api_keys: [
              {
                title: apiKeyTitle(data.name),
                type: "publishable",
                created_by: "",
              },
            ],
          },
        })
        key = result[0]
      }
      const keyChannels = await this.keyChannelIds(key.id)
      if (!keyChannels.includes(channel.id)) {
        await linkSalesChannelsToApiKeyWorkflow(this.container).run({
          input: { id: key.id, add: [channel.id] },
        })
      }

      // 3. Price list: override, active, single rule sales_channel_id
      let list = one(
        await pricing.listPriceLists({
          title: priceListTitle(data.name),
        } as any),
        "price lists"
      )
      if (!list) {
        const { result } = await createPriceListsWorkflow(this.container).run({
          input: {
            price_lists_data: [
              {
                title: priceListTitle(data.name),
                description: `Store prices of ${data.name} (store_launch only)`,
                // `type` is passed through to the pricing module; without it
                // Medusa would create a `sale` list (D-032 item 6).
                type: "override",
                status: "active",
                rules: { [CHANNEL_RULE]: [channel.id] },
                prices: [],
              } as any,
            ],
          },
        })
        list = result[0]
      }

      // 4. Channel linked to the stock location
      const locationId = await this.stockLocationId(data.stock_location_id)
      if (!(await this.channelLocationIds(channel.id)).includes(locationId)) {
        await linkSalesChannelsToStockLocationWorkflow(this.container).run({
          input: { id: locationId, add: [channel.id] },
        })
      }

      // 5. Every rule holds before the profile is written
      const problems = await this.problems({
        sales_channel_id: channel.id,
        publishable_key_id: key.id,
        price_list_id: list.id,
      })
      if (problems.length) throw storeMisconfigured(problems)

      return this.profiles.insertStoreProfile({
        sales_channel_id: channel.id,
        publishable_key_id: key.id,
        price_list_id: list.id,
        market: data.market,
        locales: data.locales,
        storefront_url: data.storefront_url,
      })
    })
  }

  /** The section 7.2 rules the store breaks now; empty means ok. */
  async inspectStore(store_id: string): Promise<SetupProblem[]> {
    return this.problems(await this.profiles.getStore(store_id))
  }

  /** Refuses (409 `store_misconfigured`) unless every setup rule holds. */
  async checkStore(store_id: string): Promise<StoreProfile> {
    const store = await this.profiles.getStore(store_id)
    const problems = await this.problems(store)
    if (problems.length) throw storeMisconfigured(problems)
    return store
  }

  /**
   * Writes store prices into the store's own list only, through
   * `batchPriceListPricesWorkflow` (upsert per variant and region). The
   * store must pass its setup check first. The store's first price sets
   * `restart_required` again, because Medusa caches rule names per process.
   */
  async setStorePrices(
    store_id: string,
    prices: unknown
  ): Promise<StorePricesResult> {
    const rows = validatePrices(prices)
    return this.locked(`store-launch:prices:${store_id}`, async () => {
      const store = await this.checkStore(store_id)
      const { plan, existing } = await this.planPrices(store, rows)

      await batchPriceListPricesWorkflow(this.container).run({
        input: {
          data: {
            id: store.price_list_id,
            create: plan.create,
            update: plan.update,
            delete: [],
          },
        },
      })
      const after =
        existing.length === 0 && plan.create.length > 0
          ? await this.profiles.markRestartRequired(store.id)
          : store
      return {
        store: after,
        created: plan.create.length,
        updated: plan.update.length,
      }
    })
  }

  /**
   * Compare-and-set of one existing store price (commerce-operations.md 7.3,
   * AG-012-02d). The store's row for the variant (and region rule) is
   * updated only if its amount still equals `expected_amount` (minor units),
   * in one conditional UPDATE, so the check and the write are atomic against
   * every writer, including ones that do not take the store lock (Medusa's
   * own price-list routes). A missing row or another amount answers 409
   * `price_changed_since_proposal` and nothing is written.
   */
  async setStorePriceIfUnchanged(
    store_id: string,
    price: unknown,
    expected_amount: unknown
  ): Promise<StorePricesResult> {
    const rows = validatePrices([price])
    const expected = toMinorString(expected_amount)
    if (expected === null || expected === "0")
      throw invalidRequest(
        "expected_amount must be a positive integer in minor units"
      )
    return this.locked(`store-launch:prices:${store_id}`, async () => {
      const store = await this.checkStore(store_id)
      const { plan } = await this.planPrices(store, rows)
      const row = plan.update[0]
      if (!row) throw priceChanged()
      const major = minorToMajorString(rows[0].amount_minor)
      // Medusa stores raw_amount without trailing zeros ("25", not "25.00").
      const rawValue = major.includes(".")
        ? major.replace(/0+$/, "").replace(/\.$/, "")
        : major
      const db = this.container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      // NOTE (IR-W2-26): this raw UPDATE bypasses Medusa module events and
      // workflow hooks. If the caching or index module is ever enabled, it
      // must be invalidated or re-indexed here.
      const result = await db.raw(
        `update price
            set amount = ?::numeric,
                raw_amount = ?::jsonb,
                updated_at = now()
          where id = ?
            and price_list_id = ?
            and deleted_at is null
            and amount = ?::numeric
        returning id`,
        [
          major,
          JSON.stringify({ value: rawValue, precision: 20 }),
          row.id,
          store.price_list_id,
          minorToMajorString(expected),
        ]
      )
      if ((result?.rows ?? []).length !== 1) throw priceChanged()
      return { store, created: 0, updated: 1 }
    })
  }

  /** Medusa lookups and the write plan of `rows` in the store's own list. */
  private async planPrices(store: StoreProfile, rows: NormalisedPrice[]) {
    const query = this.container.resolve(ContainerRegistrationKeys.QUERY)
    const pricing = this.container.resolve(Modules.PRICING)
    const regions = this.container.resolve(Modules.REGION)

    const variantIds = [...new Set(rows.map((r) => r.variant_id))]
    const { data: variants } = await query.graph({
      entity: "variant",
      fields: ["id", "price_set.id"],
      filters: { id: variantIds },
    })
    const priceSets = new Map<string, string>()
    for (const v of variants as any[])
      if (v?.price_set?.id) priceSets.set(v.id, v.price_set.id)
    const missing = variantIds.filter(
      (id) => !(variants as any[]).some((v) => v.id === id)
    )
    if (missing.length)
      throw new StoreLaunchError(
        "variant_not_found",
        404,
        `unknown variant: ${missing[0]}`
      )

    const regionIds = [
      ...new Set(rows.map((r) => r.region_id).filter(Boolean)),
    ] as string[]
    if (regionIds.length) {
      const found = await regions.listRegions({ id: regionIds })
      const unknown = regionIds.find((id) => !found.some((r) => r.id === id))
      if (unknown)
        throw new StoreLaunchError(
          "region_not_found",
          404,
          `unknown region: ${unknown}`
        )
      if (found.some((r) => r.currency_code?.toLowerCase() !== "eur"))
        throw invalidRequest("every region of a store price must use eur")
    }

    const current = await pricing.listPrices(
      { price_list_id: [store.price_list_id] } as any,
      { relations: ["price_rules"], take: null } as any
    )
    const existing: ExistingListPrice[] = (current as any[]).map((p) => ({
      id: p.id,
      price_set_id: p.price_set_id ?? p.price_set?.id,
      currency_code: String(p.currency_code),
      min_quantity: p.min_quantity == null ? null : Number(p.min_quantity),
      max_quantity: p.max_quantity == null ? null : Number(p.max_quantity),
      rules: Object.fromEntries(
        (p.price_rules ?? []).map((r: any) => [r.attribute, String(r.value)])
      ),
    }))
    const plan = planPriceWrite(rows, existing, priceSets)
    if (plan.foreign_row_ids.length)
      throw storeMisconfigured(["price_row_not_allowed"])
    return { plan, existing }
  }

  setPublicationEnabled(
    store_id: string,
    enabled: boolean,
    auth_context: AuthContextLike
  ): Promise<StoreProfile> {
    return this.profiles.setPublicationEnabled(store_id, enabled, auth_context)
  }

  setMeasurementCartCountsEnabled(
    store_id: string,
    enabled: boolean,
    auth_context: AuthContextLike
  ): Promise<StoreProfile> {
    return this.profiles.setMeasurementCartCountsEnabled(
      store_id,
      enabled,
      auth_context
    )
  }

  markRestarted(store_id: string): Promise<StoreProfile> {
    return this.profiles.markRestarted(store_id)
  }

  // ----- reads ---------------------------------------------------------------

  private async keyChannelIds(key_id: string): Promise<string[]> {
    const query = this.container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "api_key",
      fields: ["id", "sales_channels.id"],
      filters: { id: key_id },
    })
    return ((data[0] as any)?.sales_channels ?? [])
      .map((c: any) => c?.id)
      .filter(Boolean)
  }

  private async channelLocationIds(channel_id: string): Promise<string[]> {
    const query = this.container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "sales_channel",
      fields: ["id", "stock_locations.id"],
      filters: { id: channel_id },
    })
    return ((data[0] as any)?.stock_locations ?? [])
      .map((l: any) => l?.id)
      .filter(Boolean)
  }

  /** The given stock location, or the only one there is. */
  private async stockLocationId(id: string | null | undefined) {
    const locations = this.container.resolve(Modules.STOCK_LOCATION)
    if (id) {
      const [loc] = await locations.listStockLocations({ id })
      if (!loc)
        throw new StoreLaunchError(
          "stock_location_not_found",
          404,
          "stock location not found"
        )
      return loc.id
    }
    const all = await locations.listStockLocations({}, { take: 2 })
    if (all.length !== 1)
      throw new StoreLaunchError(
        "stock_location_required",
        409,
        all.length
          ? "several stock locations exist; name stock_location_id"
          : "no stock location exists"
      )
    return all[0].id
  }

  private async problems(store: {
    sales_channel_id: string
    publishable_key_id: string
    price_list_id: string
  }): Promise<SetupProblem[]> {
    const query = this.container.resolve(ContainerRegistrationKeys.QUERY)
    const salesChannels = this.container.resolve(Modules.SALES_CHANNEL)
    const pricing = this.container.resolve(Modules.PRICING)

    const [channel] = await salesChannels.listSalesChannels({
      id: store.sales_channel_id,
    })
    const { data: keys } = await query.graph({
      entity: "api_key",
      fields: ["id", "type", "revoked_at", "sales_channels.id"],
      filters: { id: store.publishable_key_id },
    })
    const key = keys[0] as any
    const [list] = await pricing.listPriceLists(
      { id: [store.price_list_id] },
      { relations: ["price_list_rules"] }
    )
    const snapshot: StoreSetupSnapshot = {
      sales_channel_id: store.sales_channel_id,
      channel: channel
        ? { id: channel.id, is_disabled: Boolean(channel.is_disabled) }
        : null,
      key: key
        ? {
            id: key.id,
            type: key.type,
            revoked: Boolean(key.revoked_at),
            channel_ids: (key.sales_channels ?? [])
              .map((c: any) => c?.id)
              .filter(Boolean),
          }
        : null,
      list: list
        ? {
            id: list.id,
            type: String(list.type),
            status: String(list.status),
            starts_at: (list.starts_at as any) ?? null,
            ends_at: (list.ends_at as any) ?? null,
            rules: ((list as any).price_list_rules ?? []).map((r: any) => ({
              attribute: r.attribute,
              values: ruleValues(r.value),
            })),
          }
        : null,
      stock_location_linked:
        channel !== undefined &&
        (await this.channelLocationIds(store.sales_channel_id)).length > 0,
    }
    return evaluateStoreSetup(snapshot)
  }
}

/** The store setup for a request or job container. */
export const storeSetup = (container: MedusaContainer) =>
  new StoreSetup(container)
