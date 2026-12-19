import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
  type OpenExceptionInput,
} from "../../lib/ops/exception-port"
import { PRICING_MODULE } from "../../modules/pricing"
import { PricingError } from "../../modules/pricing/errors"
import { majorToMinor } from "../../modules/pricing/rules"
import type PricingModuleService from "../../modules/pricing/service"
import {
  STORE_LAUNCH_MODULE,
  storeSetup,
} from "../../modules/store-launch/setup"
import type StoreLaunchModuleService from "../../modules/store-launch/service"

/**
 * Store prices for the pricing workflows (commerce-operations.md 7.3,
 * product-lifecycle.md 7.2). Prices are read from the store's own price list
 * and written only through the store_launch service (`setStorePrices`), never
 * through the admin price-list routes. Runs in the app container.
 */
export type Resolver = { resolve: (key: string) => unknown }

export type StoreRef = {
  id: string
  market: string
  currency: string
  /** Sales channel of the store; null where the gateway does not know it. */
  sales_channel_id?: string | null
}

/** One live price of a store (a variant, the region rule or null, minor units). */
export type PricedVariant = {
  variant_id: string
  region_id: string | null
  amount_minor: number
}

export interface StorePriceGateway {
  /** The store, or 404 `store_not_found`. */
  store(store_id: string): Promise<StoreRef>
  /** The store's own price of a variant (and region rule), minor units, or null. */
  read(
    store_id: string,
    variant_id: string,
    region_id: string | null
  ): Promise<number | null>
  /**
   * Compare-and-set: writes `amount_minor` only if the store price still is
   * `expected_minor`, atomically in the database; otherwise 409
   * `price_changed_since_proposal` and nothing is written (AG-012-02d).
   */
  write(
    store_id: string,
    variant_id: string,
    region_id: string | null,
    amount_minor: number,
    expected_minor: number
  ): Promise<void>
  /** Whether a product variant exists in Medusa. */
  variantExists(variant_id: string): Promise<boolean>
  /** Every store (FINAL-03: alert runs also cover stores without proposals). */
  stores(): Promise<StoreRef[]>
  /** Every live price of the store's own price list that `read` would return. */
  listPriced(store_id: string): Promise<PricedVariant[]>
}

const REGION_RULE = "region_id"
/** Price set ids per variant-link query in `listPriced` (L4). */
export const LINK_CHUNK = 500
export const PRICE_CHANGED = "price_changed_since_proposal"

/** Medusa implementation over the store_launch service and the pricing module. */
export class MedusaStorePrices implements StorePriceGateway {
  constructor(private readonly container: Resolver) {}

  private profiles() {
    return this.container.resolve(
      STORE_LAUNCH_MODULE
    ) as StoreLaunchModuleService
  }

  async store(store_id: string): Promise<StoreRef> {
    const s = await this.profiles().getStore(store_id)
    return {
      id: s.id,
      market: s.market,
      currency: s.currency,
      sales_channel_id: s.sales_channel_id ?? null,
    }
  }

  async stores(): Promise<StoreRef[]> {
    return (await this.profiles().listStores()).map((s) => ({
      id: s.id,
      market: s.market,
      currency: s.currency,
      sales_channel_id: s.sales_channel_id ?? null,
    }))
  }

  async listPriced(store_id: string): Promise<PricedVariant[]> {
    const store = await this.profiles().getStore(store_id)
    const pricing = this.container.resolve(Modules.PRICING) as {
      listPrices(f: unknown, c: unknown): Promise<any[]>
    }
    const rows = await pricing.listPrices(
      { price_list_id: [store.price_list_id] },
      { relations: ["price_rules"], take: null }
    )
    const bySet = new Map<string, { region: string | null; minor: number }[]>()
    for (const p of rows) {
      const rules = (p.price_rules ?? []) as {
        attribute: string
        value: unknown
      }[]
      if (
        String(p.currency_code).toLowerCase() !== store.currency ||
        p.min_quantity != null ||
        p.max_quantity != null ||
        !rules.every((r) => r.attribute === REGION_RULE) ||
        typeof p.price_set_id !== "string"
      )
        continue
      const minor = majorToMinor(p.raw_amount?.value ?? p.amount)
      if (minor === null) continue
      const region = rules.find((r) => r.attribute === REGION_RULE)
      const list = bySet.get(p.price_set_id) ?? []
      list.push({ region: region ? String(region.value) : null, minor })
      bySet.set(p.price_set_id, list)
    }
    if (!bySet.size) return []
    const query = this.container.resolve(ContainerRegistrationKeys.QUERY) as {
      graph(q: unknown): Promise<{ data: any[] }>
    }
    // IR-W2-273 L4: read only the variant links of the price sets found,
    // in chunks, not every variant in the database
    const out: PricedVariant[] = []
    const ids = [...bySet.keys()].sort()
    for (let i = 0; i < ids.length; i += LINK_CHUNK) {
      const { data } = await query.graph({
        entity: "product_variant_price_set",
        fields: ["variant_id", "price_set_id"],
        filters: { price_set_id: ids.slice(i, i + LINK_CHUNK) },
      })
      for (const l of data) {
        if (typeof l?.variant_id !== "string") continue
        for (const pr of bySet.get(l.price_set_id) ?? [])
          out.push({
            variant_id: l.variant_id,
            region_id: pr.region,
            amount_minor: pr.minor,
          })
      }
    }
    return out
  }

  async read(
    store_id: string,
    variant_id: string,
    region_id: string | null
  ): Promise<number | null> {
    const store = await this.profiles().getStore(store_id)
    const query = this.container.resolve(ContainerRegistrationKeys.QUERY) as {
      graph(q: unknown): Promise<{ data: any[] }>
    }
    const { data } = await query.graph({
      entity: "variant",
      fields: ["id", "price_set.id"],
      filters: { id: variant_id },
    })
    const priceSet = data[0]?.price_set?.id
    if (!priceSet) return null
    const pricing = this.container.resolve(Modules.PRICING) as {
      listPrices(f: unknown, c: unknown): Promise<any[]>
    }
    const rows = await pricing.listPrices(
      { price_list_id: [store.price_list_id], price_set_id: [priceSet] },
      { relations: ["price_rules"], take: null }
    )
    const hits = rows.filter((p) => {
      const rules = (p.price_rules ?? []) as {
        attribute: string
        value: unknown
      }[]
      const region = rules.find((r) => r.attribute === REGION_RULE)
      return (
        String(p.currency_code).toLowerCase() === store.currency &&
        p.min_quantity == null &&
        p.max_quantity == null &&
        rules.every((r) => r.attribute === REGION_RULE) &&
        (region ? String(region.value) : null) === region_id
      )
    })
    if (hits.length !== 1) return null
    const minor = majorToMinor(hits[0].raw_amount?.value ?? hits[0].amount)
    if (minor === null)
      throw new PricingError(
        "store_price_unreadable",
        409,
        "the store price is not an amount in minor units"
      )
    return minor
  }

  async write(
    store_id: string,
    variant_id: string,
    region_id: string | null,
    amount_minor: number,
    expected_minor: number
  ): Promise<void> {
    const store = await this.profiles().getStore(store_id)
    try {
      await storeSetup(this.container as any).setStorePriceIfUnchanged(
        store_id,
        {
          variant_id,
          amount: amount_minor,
          currency: store.currency,
          region_id,
        },
        expected_minor
      )
    } catch (e) {
      if ((e as { code?: string })?.code === PRICE_CHANGED)
        throw new PricingError(
          PRICE_CHANGED,
          409,
          "the store price changed before the write"
        )
      throw e
    }
  }

  async variantExists(variant_id: string): Promise<boolean> {
    const query = this.container.resolve(ContainerRegistrationKeys.QUERY) as {
      graph(q: unknown): Promise<{ data: any[] }>
    }
    const { data } = await query.graph({
      entity: "variant",
      fields: ["id"],
      filters: { id: variant_id },
    })
    return data.length > 0
  }
}

/** Container key a test may bind a gateway to; otherwise the Medusa one is used. */
export const STORE_PRICE_GATEWAY_KEY = "pricing_store_price_gateway"

export function resolveStorePrices(container: Resolver): StorePriceGateway {
  try {
    const bound = container.resolve(STORE_PRICE_GATEWAY_KEY) as
      StorePriceGateway | undefined
    if (bound && typeof bound.read === "function") return bound
  } catch {
    // not bound: use Medusa
  }
  return new MedusaStorePrices(container)
}

export const pricingService = (container: Resolver) =>
  container.resolve(PRICING_MODULE) as PricingModuleService

type Logger = { warn(msg: string): void }

export function log(container: Resolver, event: string, fields: object) {
  try {
    ;(container.resolve(ContainerRegistrationKeys.LOGGER) as Logger).warn(
      formatLog("pricing", event, fields as Record<string, unknown>)
    )
  } catch {
    // no logger
  }
}

/**
 * Opens an exception through the bound ExceptionPort. A missing port or a
 * failed open is logged (codes only) and never undoes the pricing record.
 */
export async function openException(
  container: Resolver,
  input: OpenExceptionInput
): Promise<string | null> {
  let port: ExceptionPort | null = null
  try {
    const v = container.resolve(EXCEPTION_PORT_KEY) as ExceptionPort
    port = v && typeof v.open === "function" ? v : null
  } catch {
    port = null
  }
  if (!port) {
    log(container, "exception.port_missing", { reason_code: input.reason_code })
    return null
  }
  try {
    return (await port.open(input)).id
  } catch (e) {
    log(container, "exception.open_failed", {
      reason_code: input.reason_code,
      code: (e as { code?: string })?.code ?? "unknown",
    })
    return null
  }
}

/** Runs `job` under a lock on one store price; 423 `price_busy` if it cannot get it. */
export async function withPriceLock<T>(
  container: Resolver,
  key: string,
  job: () => Promise<T>,
  timeout_s = 10
): Promise<T> {
  const locking = container.resolve(Modules.LOCKING) as {
    execute<R>(
      k: string,
      j: () => Promise<R>,
      o: { timeout: number }
    ): Promise<R>
  }
  let started = false
  try {
    return await locking.execute(
      `pricing:price:${key}`,
      async () => {
        started = true
        return job()
      },
      { timeout: timeout_s }
    )
  } catch (e) {
    if (!started)
      throw new PricingError(
        "price_busy",
        423,
        "another change of this price is in progress"
      )
    throw e
  }
}
