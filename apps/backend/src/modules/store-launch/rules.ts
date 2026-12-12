import { LOCALES, type Locale, type Market } from "../../lib/validation/types"
import { invalidRequest } from "./errors"

/**
 * Pure rules of the store_launch module (product-lifecycle.md section 7.2):
 * input checks, the store setup check over a snapshot of Medusa records, and
 * the plan of a store price write. No database or network.
 */

export const STORE_MARKETS = ["nl", "de"] as const satisfies readonly Market[]
export const MAX_PRICE_ROWS = 1000
/** Rule attribute of the store's price list (section 7.2). */
export const CHANNEL_RULE = "sales_channel_id"
/** The only rule a store price row may carry. */
export const REGION_RULE = "region_id"

const ID = /^[A-Za-z0-9_-]{1,128}$/
const NAME_MAX = 120
const URL_MAX = 2048
const MINOR = /^(0|[1-9][0-9]{0,14})$/

export type CreateStoreInput = {
  name: string
  market: Market
  locales: Locale[]
  storefront_url: string
  /** Optional; defaults to the only stock location. */
  stock_location_id?: string | null
}

export type StorePriceInput = {
  variant_id: string
  /** Integer minor units (cents), as a decimal string or a safe integer. */
  amount: string | number
  currency: "eur"
  region_id?: string | null
}

export type NormalisedPrice = {
  variant_id: string
  amount_minor: string
  currency: "eur"
  region_id: string | null
}

export const isId = (v: unknown): v is string =>
  typeof v === "string" && ID.test(v)

export function requireId(v: unknown, name: string): string {
  if (!isId(v)) throw invalidRequest(`${name} is invalid`)
  return v
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function onlyKeys(o: Record<string, unknown>, allowed: string[], what: string) {
  const extra = Object.keys(o).filter((k) => !allowed.includes(k))
  if (extra.length)
    throw invalidRequest(
      `${what} has unknown fields: ${extra.sort().join(", ")}`
    )
}

/** Storefront URL: https, or http only for localhost; no credentials. */
export function isStorefrontUrl(v: unknown): v is string {
  if (typeof v !== "string" || v.length === 0 || v.length > URL_MAX)
    return false
  let u: URL
  try {
    u = new URL(v)
  } catch {
    return false
  }
  if (u.username || u.password) return false
  if (u.protocol === "https:") return true
  return (
    u.protocol === "http:" &&
    (u.hostname === "localhost" || u.hostname === "127.0.0.1")
  )
}

export function validateCreateInput(input: unknown): CreateStoreInput {
  if (!isPlainObject(input)) throw invalidRequest("body must be an object")
  onlyKeys(
    input,
    ["name", "market", "locales", "storefront_url", "stock_location_id"],
    "store"
  )
  const name = typeof input.name === "string" ? input.name.trim() : ""
  if (!name || name.length > NAME_MAX || /[\u0000-\u001f\u007f]/.test(name))
    throw invalidRequest("name is invalid")
  if (!(STORE_MARKETS as readonly unknown[]).includes(input.market))
    throw invalidRequest("market must be nl or de")
  const locales = input.locales
  if (
    !Array.isArray(locales) ||
    locales.length === 0 ||
    locales.some((l) => !(LOCALES as readonly unknown[]).includes(l)) ||
    new Set(locales).size !== locales.length
  )
    throw invalidRequest(
      `locales must be distinct values of ${LOCALES.join(", ")}`
    )
  if (!isStorefrontUrl(input.storefront_url))
    throw invalidRequest("storefront_url is invalid")
  const stock_location_id =
    input.stock_location_id === undefined || input.stock_location_id === null
      ? null
      : requireId(input.stock_location_id, "stock_location_id")
  return {
    name,
    market: input.market as Market,
    locales: [...(locales as Locale[])].sort(),
    storefront_url: input.storefront_url,
    stock_location_id,
  }
}

/** Integer minor units as a canonical decimal string, or null. */
export function toMinorString(v: unknown): string | null {
  if (typeof v === "number")
    return Number.isSafeInteger(v) && v >= 0 ? String(v) : null
  if (typeof v === "string" && MINOR.test(v)) return v
  return null
}

/** Medusa stores major units: 2500 (cents) -> 25 (EUR). Exact for <= 15 digits. */
export function minorToMajor(minor: string): number {
  return Number(minorToMajorString(minor))
}

/** Exact decimal string of a minor amount, e.g. "2500" -> "25.00". */
export function minorToMajorString(minor: string): string {
  if (!MINOR.test(minor)) throw invalidRequest("amount is invalid")
  const whole = minor.length > 2 ? minor.slice(0, -2) : "0"
  const cents = minor.padStart(2, "0").slice(-2)
  return `${whole}.${cents}`
}

/**
 * Store prices: EUR, integer minor units above zero, an optional region rule,
 * nothing else (no quantity tiers, no other rule). One row per variant and
 * region; a row without region and one with a region may coexist.
 */
export function validatePrices(prices: unknown): NormalisedPrice[] {
  if (!Array.isArray(prices) || prices.length === 0)
    throw invalidRequest("prices must be a non-empty array")
  if (prices.length > MAX_PRICE_ROWS)
    throw invalidRequest(`at most ${MAX_PRICE_ROWS} prices per request`)
  const seen = new Set<string>()
  return prices.map((p, i) => {
    if (!isPlainObject(p)) throw invalidRequest(`prices[${i}] is invalid`)
    onlyKeys(
      p,
      ["variant_id", "amount", "currency", "region_id"],
      `prices[${i}]`
    )
    const variant_id = requireId(p.variant_id, `prices[${i}].variant_id`)
    const amount_minor = toMinorString(p.amount)
    if (amount_minor === null || amount_minor === "0")
      throw invalidRequest(
        `prices[${i}].amount must be a positive integer in minor units`
      )
    if (p.currency !== "eur")
      throw invalidRequest(`prices[${i}].currency must be eur`)
    const region_id =
      p.region_id === undefined || p.region_id === null
        ? null
        : requireId(p.region_id, `prices[${i}].region_id`)
    const key = `${variant_id}\u0000${region_id ?? ""}`
    if (seen.has(key))
      throw invalidRequest(`prices[${i}] repeats a variant and region`)
    seen.add(key)
    return { variant_id, amount_minor, currency: "eur", region_id }
  })
}

// ----- store setup check ------------------------------------------------------

/** What `checkStore` reads from Medusa; null means the record is missing. */
export type StoreSetupSnapshot = {
  sales_channel_id: string
  channel: { id: string; is_disabled: boolean } | null
  key: {
    id: string
    type: string
    revoked: boolean
    channel_ids: string[]
  } | null
  list: {
    id: string
    type: string
    status: string
    starts_at: Date | string | null
    ends_at: Date | string | null
    rules: { attribute: string; values: string[] }[]
  } | null
  /** Whether the channel is linked to at least one stock location. */
  stock_location_linked: boolean
}

export const SETUP_PROBLEMS = [
  "sales_channel_missing",
  "sales_channel_disabled",
  "publishable_key_missing",
  "publishable_key_not_publishable",
  "publishable_key_revoked",
  "publishable_key_other_channel",
  "price_list_missing",
  "price_list_not_override",
  "price_list_not_active",
  "price_list_rule_invalid",
  "stock_location_link_missing",
] as const
export type SetupProblem = (typeof SETUP_PROBLEMS)[number]

const time = (v: Date | string | null) =>
  v === null ? null : new Date(v).getTime()

/** Normalises a Medusa list rule value (string or string[]) to an array. */
export function ruleValues(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String)
  if (v === null || v === undefined) return []
  return [String(v)]
}

/** Every rule of section 7.2 the store breaks; empty means the setup is ok. */
export function evaluateStoreSetup(
  s: StoreSetupSnapshot,
  now: Date = new Date()
): SetupProblem[] {
  const out: SetupProblem[] = []
  const ch = s.sales_channel_id
  if (!s.channel) out.push("sales_channel_missing")
  else if (s.channel.is_disabled) out.push("sales_channel_disabled")

  if (!s.key) out.push("publishable_key_missing")
  else {
    if (s.key.type !== "publishable")
      out.push("publishable_key_not_publishable")
    if (s.key.revoked) out.push("publishable_key_revoked")
    if (s.key.channel_ids.length !== 1 || s.key.channel_ids[0] !== ch)
      out.push("publishable_key_other_channel")
  }

  if (!s.list) out.push("price_list_missing")
  else {
    if (s.list.type !== "override") out.push("price_list_not_override")
    const start = time(s.list.starts_at)
    const end = time(s.list.ends_at)
    if (
      s.list.status !== "active" ||
      (start !== null && start > now.getTime()) ||
      (end !== null && end <= now.getTime())
    )
      out.push("price_list_not_active")
    const r = s.list.rules
    if (
      r.length !== 1 ||
      r[0].attribute !== CHANNEL_RULE ||
      r[0].values.length !== 1 ||
      r[0].values[0] !== ch
    )
      out.push("price_list_rule_invalid")
  }

  if (!s.stock_location_linked) out.push("stock_location_link_missing")
  return out
}

// ----- store price write plan -------------------------------------------------

/** A price row already in the store's list (Medusa `price`). */
export type ExistingListPrice = {
  id: string
  price_set_id: string
  currency_code: string
  min_quantity: number | null
  max_quantity: number | null
  rules: Record<string, string>
}

export type PriceWritePlan = {
  create: {
    variant_id: string
    currency_code: "eur"
    amount: number
    rules?: Record<string, string>
  }[]
  update: {
    id: string
    variant_id: string
    currency_code: "eur"
    amount: number
    rules?: Record<string, string>
  }[]
  /** Existing rows the list may not hold (tiers or other rules). */
  foreign_row_ids: string[]
}

const rowAllowed = (r: ExistingListPrice) =>
  r.min_quantity === null &&
  r.max_quantity === null &&
  r.currency_code.toLowerCase() === "eur" &&
  Object.keys(r.rules).every((k) => k === REGION_RULE)

/**
 * Upsert plan: a row matches an existing one by price set, currency and
 * region rule. `variantPriceSets` maps every input variant to its price set.
 */
export function planPriceWrite(
  prices: NormalisedPrice[],
  existing: ExistingListPrice[],
  variantPriceSets: Map<string, string>
): PriceWritePlan {
  const foreign_row_ids = existing
    .filter((r) => !rowAllowed(r))
    .map((r) => r.id)
  const byKey = new Map<string, ExistingListPrice>()
  for (const r of existing) {
    if (!rowAllowed(r)) continue
    byKey.set(`${r.price_set_id}\u0000${r.rules[REGION_RULE] ?? ""}`, r)
  }
  const plan: PriceWritePlan = { create: [], update: [], foreign_row_ids }
  for (const p of prices) {
    const priceSet = variantPriceSets.get(p.variant_id)
    if (!priceSet)
      throw invalidRequest(`variant ${p.variant_id} has no price set`)
    const row = {
      variant_id: p.variant_id,
      currency_code: "eur" as const,
      amount: minorToMajor(p.amount_minor),
      ...(p.region_id ? { rules: { [REGION_RULE]: p.region_id } } : {}),
    }
    const hit = byKey.get(`${priceSet}\u0000${p.region_id ?? ""}`)
    if (hit) plan.update.push({ id: hit.id, ...row })
    else plan.create.push(row)
  }
  return plan
}

/** Deterministic Medusa titles derived from the store name. */
export const priceListTitle = (name: string) => `Store prices: ${name}`
export const apiKeyTitle = (name: string) => `Storefront: ${name}`
