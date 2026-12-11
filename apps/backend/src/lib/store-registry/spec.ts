import { z } from "@medusajs/framework/zod"
import { getTestMarket, type MarketDefinition } from "../markets"
import { isSupportedCurrency } from "../currency"
import { LOCALES } from "../validation/types"
import { invalidRequest } from "./errors"
import { INITIAL_STATUSES, type InitialStatus } from "./status"
import {
  DEFAULT_STOREFRONT_CONFIG,
  storefrontConfigSchema,
  type StorefrontConfig,
} from "./storefront-config"

/**
 * Provisioning spec (commerce-operations.md 9.2): everything needed to add a
 * store reproducibly. Untrusted input, validated here; the same spec always
 * yields the same plan.
 */

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "control characters")
const ref = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, "must be a reference id")
const routeId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)

export const policyRefsSchema = z.strictObject({
  terms: ref,
  privacy: ref,
  returns: ref,
  imprint: ref,
})
export type PolicyRefs = z.infer<typeof policyRefsSchema>

const distinct = <T>(a: T[]) => new Set(a).size === a.length

export const provisionSpecSchema = z.strictObject({
  /** Sales channel name; the idempotency key of the Medusa side (store_launch). */
  name: text(120),
  brand: text(80),
  niche: text(80),
  /** First entry is the primary market, the one `store_profile` records. */
  markets: z
    .array(z.string())
    .min(1)
    .max(8)
    .refine(distinct, "duplicate market"),
  languages: z
    .array(z.enum(LOCALES))
    .min(1)
    .refine(distinct, "duplicate language"),
  currencies: z.array(z.string()).min(1).refine(distinct, "duplicate currency"),
  storefront_url: z.string().min(1).max(2048),
  stock_location_id: routeId.nullish(),
  policy_refs: policyRefsSchema,
  automation_policy_refs: z
    .array(ref)
    .max(32)
    .refine(distinct, "duplicate ref")
    .default([]),
  storefront: storefrontConfigSchema.optional(),
  initial_status: z.enum(INITIAL_STATUSES).default("draft"),
})

export type ProvisionSpec = {
  name: string
  brand: string
  niche: string
  markets: string[]
  languages: string[]
  currencies: string[]
  storefront_url: string
  stock_location_id: string | null
  policy_refs: PolicyRefs
  automation_policy_refs: string[]
  storefront: StorefrontConfig
  initial_status: InitialStatus
}

/**
 * `store_profile` (PROMPT-007, D-032) holds one market and EUR only; this
 * package extends it and never changes it, so a spec outside that range is
 * refused rather than half provisioned.
 */
const PROFILE_CURRENCY = "eur"

/**
 * Parses and cross-checks a spec against the market definitions in
 * `src/lib/markets` (NL and DE have test configuration only, D-021).
 * Throws 400 `invalid_request` with the first problem.
 */
export function parseProvisionSpec(input: unknown): {
  spec: ProvisionSpec
  markets: MarketDefinition[]
} {
  const r = provisionSpecSchema.safeParse(input ?? {})
  if (!r.success) {
    const issue = r.error.issues[0]
    throw invalidRequest(
      `${issue.path.join(".") || "spec"}: ${issue.message}`.slice(0, 300)
    )
  }
  const s = r.data
  const markets: MarketDefinition[] = []
  for (const code of s.markets) {
    const m = getTestMarket(code)
    if (!m)
      throw invalidRequest(`markets: ${code.slice(0, 16)} has no configuration`)
    markets.push(m)
  }
  const marketLanguages = new Set(markets.flatMap((m) => m.languages))
  const stray = s.languages.find((l) => !marketLanguages.has(l))
  if (stray)
    throw invalidRequest(
      `languages: ${stray} is not a language of the store's markets`
    )
  for (const c of s.currencies)
    if (!isSupportedCurrency(c))
      throw invalidRequest(`currencies: ${c.slice(0, 8)} is not supported`)
  const missing = markets.find((m) => !s.currencies.includes(m.currency))
  if (missing)
    throw invalidRequest(
      `currencies: market ${missing.code} needs ${missing.currency}`
    )
  if (s.currencies.some((c) => c !== PROFILE_CURRENCY))
    throw invalidRequest("currencies: store_profile supports eur only")
  return {
    spec: {
      name: s.name,
      brand: s.brand,
      niche: s.niche,
      markets: [...s.markets],
      languages: [...s.languages],
      currencies: [...s.currencies],
      storefront_url: s.storefront_url,
      stock_location_id: s.stock_location_id ?? null,
      policy_refs: { ...s.policy_refs },
      automation_policy_refs: [...s.automation_policy_refs],
      storefront: structuredClone(s.storefront ?? DEFAULT_STOREFRONT_CONFIG),
      initial_status: s.initial_status,
    },
    markets,
  }
}

/** The input `store_launch` takes for the Medusa side (its own validation applies). */
export function storeLaunchInput(spec: ProvisionSpec) {
  return {
    name: spec.name,
    market: spec.markets[0],
    locales: spec.languages,
    storefront_url: spec.storefront_url,
    stock_location_id: spec.stock_location_id,
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object")
    return `{${Object.keys(value as object)
      .sort()
      .map(
        (k) =>
          `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`
      )
      .join(",")}}`
  return JSON.stringify(value)
}

/**
 * Canonical JSON of the registry part of a spec (order of sets ignored),
 * including the initial storefront config, so a repeat with other settings
 * is a conflict instead of a silent no-op.
 */
export function registrySpecKey(spec: ProvisionSpec): string {
  return canonical({
    brand: spec.brand,
    niche: spec.niche,
    markets: spec.markets,
    languages: [...spec.languages].sort(),
    currencies: [...spec.currencies].sort(),
    policy_refs: spec.policy_refs,
    automation_policy_refs: [...spec.automation_policy_refs].sort(),
    storefront: spec.storefront,
  })
}
