import { createHash } from "node:crypto"
import { z } from "@medusajs/framework/zod"
import type {
  Authorization,
  GovernanceActor,
  GovernancePort,
} from "../ops/governance-port"
import {
  isSupportedCurrency,
  type SupportedCurrency,
} from "../currency/exponents"
import { SHIPPING_RATES } from "./shipping"

/**
 * Market definitions (commerce-operations.md section 9.1, frozen v1).
 * Pure: no storage. `active` is reachable only through the governance action
 * `market.activate` (level 0 until an owner decision), so with the default
 * `DenyAllGovernance` binding no market can be activated.
 */
export const MARKET_STATUSES = [
  "proposed",
  "reviewed",
  "active",
  "paused",
] as const
export type MarketStatus = (typeof MARKET_STATUSES)[number]

export const MARKET_ACTIVATE_ACTION = "market.activate"

/** Label every test configuration carries (D-021). */
export const MARKET_TEST_LABEL = "TEST CONFIGURATION"

/** Consumer policy reference of a market whose policy the owner has not decided. */
export const PENDING_CONSUMER_POLICY = "pending-owner-policy"

export type MarketDefinition = {
  code: string
  countries: string[]
  languages: string[]
  currency: SupportedCurrency
  shipping: { profile_ref: string; note: string }
  supplier_eligibility: {
    ships_to: string[]
    require_known_cost_currency: boolean
  }
  payment_methods: string[]
  tax_config_ref: string
  consumer_policy_ref: string
  product_restrictions: string[]
  disclosures: string[]
  marketing_restrictions: string[]
  status: MarketStatus
  /** `test` for D-021 test configuration; nothing here is a real policy. */
  configuration: "test"
}

const ref = z.string().min(1).max(128)
const countryCode = z.string().regex(/^[a-z]{2}$/)
const languageTag = z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/)

export const marketDefinitionSchema = z
  .object({
    code: z.string().regex(/^[a-z]{2,8}$/),
    countries: z.array(countryCode).min(1),
    languages: z.array(languageTag).min(1),
    currency: z
      .string()
      .refine(isSupportedCurrency, { message: "unsupported_currency" }),
    shipping: z
      .object({ profile_ref: ref, note: z.string().max(256) })
      .strict(),
    supplier_eligibility: z
      .object({
        ships_to: z.array(countryCode).min(1),
        require_known_cost_currency: z.boolean(),
      })
      .strict(),
    payment_methods: z.array(ref).min(1),
    tax_config_ref: ref,
    consumer_policy_ref: ref,
    product_restrictions: z.array(ref),
    disclosures: z.array(z.string().min(1).max(256)),
    marketing_restrictions: z.array(ref),
    status: z.enum(MARKET_STATUSES),
    configuration: z.literal("test"),
  })
  .strict()

/** Validates an untrusted market definition. */
export function parseMarketDefinition(input: unknown): MarketDefinition | null {
  const parsed = marketDefinitionSchema.safeParse(input)
  return parsed.success ? (parsed.data as MarketDefinition) : null
}

const testMarket = (
  code: "nl" | "de",
  language: string,
  vatRef: string
): MarketDefinition => ({
  code,
  countries: [code],
  languages: [language],
  currency: "eur",
  shipping: {
    profile_ref: "standard-shipping-d045",
    note: `Standard shipping EUR ${(SHIPPING_RATES[code].amount_minor / 100).toFixed(2)} incl. VAT, free from EUR ${SHIPPING_RATES[code].free_from_minor / 100} (D-045)`,
  },
  supplier_eligibility: { ships_to: [code], require_known_cost_currency: true },
  payment_methods: ["pp_stripe-checkout_stripe-checkout"],
  tax_config_ref: vatRef,
  consumer_policy_ref: PENDING_CONSUMER_POLICY,
  product_restrictions: [],
  disclosures: [
    MARKET_TEST_LABEL,
    "demo store, no real orders, test payments only",
  ],
  marketing_restrictions: ["no-live-campaigns"],
  status: "proposed",
  configuration: "test",
})

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}

/**
 * NL and DE are the only markets with test configuration (D-014, D-021).
 * VAT refs point at the D-021 test rates (NL 21 %, DE 19 %); they are not a
 * tax policy, and the consumer policy is still pending an owner decision.
 */
export const TEST_MARKETS: Readonly<Record<"nl" | "de", MarketDefinition>> =
  deepFreeze({
    nl: testMarket("nl", "nl-NL", "d021-test-vat-nl-2100bp"),
    de: testMarket("de", "de-DE", "d021-test-vat-de-1900bp"),
  })

export function getTestMarket(code: string): MarketDefinition | null {
  return code === "nl" || code === "de"
    ? structuredClone(TEST_MARKETS[code])
    : null
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object") {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (k) =>
          `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`
      )
    return `{${entries.join(",")}}`
  }
  return JSON.stringify(value)
}

/**
 * SHA-256 of the canonical JSON of the whole definition (keys sorted at
 * every level). Sent in the `market.activate` params so an approval binds
 * exactly the definition that is activated.
 */
export function marketDefinitionHash(market: MarketDefinition): string {
  return createHash("sha256").update(canonical(market)).digest("hex")
}

/** Transitions that need no governance. `active` is never one of them. */
const PLAIN_TRANSITIONS: Readonly<
  Record<MarketStatus, readonly MarketStatus[]>
> = {
  proposed: ["reviewed"],
  reviewed: ["proposed"],
  active: ["paused"],
  paused: ["reviewed"],
}

/** Statuses from which `market.activate` may be requested. */
const ACTIVATABLE_FROM: readonly MarketStatus[] = ["reviewed", "paused"]

export type MarketTransitionResult =
  { ok: true; market: MarketDefinition } | { ok: false; reason: string }

/** Pure status change for every transition except activation. */
export function transitionMarket(
  market: MarketDefinition,
  to: MarketStatus
): MarketTransitionResult {
  if (to === "active") {
    return { ok: false, reason: "activation_requires_governance" }
  }
  if (!PLAIN_TRANSITIONS[market.status].includes(to)) {
    return { ok: false, reason: `invalid_transition:${market.status}->${to}` }
  }
  return { ok: true, market: { ...structuredClone(market), status: to } }
}

export type MarketActivationResult =
  | { ok: true; market: MarketDefinition; authorization: Authorization }
  | { ok: false; reason: string; authorization?: Authorization }

/**
 * Activation guard. Checks locally first (valid definition, a market with
 * test configuration, status `reviewed` or `paused`, a decided consumer
 * policy, an idempotency key), then asks governance
 * for `market.activate` and returns an `active` copy only on `allow`.
 * `require_approval` and `deny` are refusals. Nothing is stored here: the
 * wave 2 caller persists the result and then calls `governance.confirm`.
 */
export async function activateMarket(
  input: MarketDefinition,
  deps: {
    governance: GovernancePort
    actor: GovernanceActor
    idempotency_key: string
  }
): Promise<MarketActivationResult> {
  // Keep the validated snapshot across the asynchronous governance decision.
  const market = parseMarketDefinition(input)
  if (!market) {
    return { ok: false, reason: "invalid_market_definition" }
  }
  if (!getTestMarket(market.code)) {
    return { ok: false, reason: "market_not_configured" }
  }
  if (!ACTIVATABLE_FROM.includes(market.status)) {
    return { ok: false, reason: `invalid_transition:${market.status}->active` }
  }
  if (market.consumer_policy_ref === PENDING_CONSUMER_POLICY) {
    return { ok: false, reason: "consumer_policy_pending" }
  }
  if (!deps.idempotency_key) {
    return { ok: false, reason: "idempotency_key_required" }
  }
  const authorization = await deps.governance.authorize({
    actor: deps.actor,
    action: MARKET_ACTIVATE_ACTION,
    store_id: null,
    market: market.code,
    resource: { type: "market", id: market.code },
    // Activating a market changes what customers can buy: never a simulation.
    effect_mode: "live",
    params: {
      code: market.code,
      from_status: market.status,
      definition_hash: marketDefinitionHash(market),
    },
    risk: "high",
    idempotency_key: deps.idempotency_key,
  })
  if (authorization.decision !== "allow") {
    return {
      ok: false,
      reason: `governance_${authorization.decision}`,
      authorization,
    }
  }
  return {
    ok: true,
    market: { ...market, status: "active" },
    authorization,
  }
}
