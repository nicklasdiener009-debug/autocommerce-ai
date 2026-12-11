import type { z } from "@medusajs/framework/zod"

/**
 * AI abstraction (product-lifecycle.md section 6). Disabled by default; the
 * AI budget is EUR 0 until revenue. Only `DisabledProvider` and, in tests,
 * `FixtureProvider` exist. Inputs are product data only (customer fields are
 * refused); outputs are validated against the request schema and are always
 * `ai_suggested`: they never satisfy a mandatory check or change a score.
 * Research scoring and core commerce code never import this directory.
 */

export type AiRequest<T> = {
  task: string
  schema: z.ZodType<T>
  inputs: Record<string, unknown>
}

export type AiResult<T> = {
  output: T
  model: string
  provider: string
  evidence: "ai_suggested"
}

export interface AiProvider {
  readonly id: string
  /** Configured cost per call in EUR (0 for the built-in providers). */
  readonly cost_eur: number
  generate<T>(request: AiRequest<T>): Promise<AiResult<T>>
}

export class AiError extends Error {
  constructor(
    readonly code:
      | "ai_disabled"
      | "ai_config_invalid"
      | "ai_budget_exceeded"
      | "ai_customer_data"
      | "ai_output_invalid"
      | "ai_fixture_missing",
    message: string
  ) {
    super(message)
    this.name = "AiError"
  }
}

/** Default provider: every call fails with `ai_disabled`. */
export class DisabledProvider implements AiProvider {
  readonly id = "disabled"
  readonly cost_eur = 0
  async generate<T>(_request: AiRequest<T>): Promise<AiResult<T>> {
    throw new AiError("ai_disabled", "AI is disabled (AI_PROVIDER is empty)")
  }
}

/** Test provider: answers from a fixed map by task, validated like any output. */
export class FixtureProvider implements AiProvider {
  readonly id = "fixture"
  readonly cost_eur = 0
  constructor(private readonly answers: Record<string, unknown> = {}) {}
  async generate<T>(request: AiRequest<T>): Promise<AiResult<T>> {
    if (!(request.task in this.answers)) {
      throw new AiError(
        "ai_fixture_missing",
        `no fixture for task ${request.task.slice(0, 40)}`
      )
    }
    return {
      output: this.answers[request.task] as T,
      model: "fixture",
      provider: this.id,
      evidence: "ai_suggested",
    }
  }
}

/** Keys that identify a customer or an order (compared case-insensitively, `-` and `_` ignored). */
export const CUSTOMER_KEYS = [
  "email",
  "name",
  "first_name",
  "last_name",
  "full_name",
  "customer_name",
  "phone",
  "address",
  "address_1",
  "address_2",
  "shipping_address",
  "billing_address",
  "postal_code",
  "customer_id",
  "order_id",
  "order_ref",
  "display_id",
  "cart_id",
  "payment_id",
]
const fold = (k: string) => k.toLowerCase().replace(/[-_\s]/g, "")
const CUSTOMER = new Set(CUSTOMER_KEYS.map(fold))
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/
const ORDER_ID = /\border_[0-9A-Z]{10,}\b/

/** Throws `ai_customer_data` when any key or string value looks like customer data. */
export function assertNoCustomerData(
  value: unknown,
  path = "inputs",
  depth = 0
): void {
  if (depth > 20)
    throw new AiError("ai_customer_data", `${path}: nested too deep`)
  if (typeof value === "string") {
    if (EMAIL.test(value) || ORDER_ID.test(value)) {
      throw new AiError(
        "ai_customer_data",
        `${path}: looks like customer or order data`
      )
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoCustomerData(v, `${path}[${i}]`, depth + 1))
    return
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (CUSTOMER.has(fold(k))) {
        throw new AiError(
          "ai_customer_data",
          `${path}.${k.slice(0, 40)}: customer field`
        )
      }
      assertNoCustomerData(v, `${path}.${k.slice(0, 40)}`, depth + 1)
    }
  }
}

/** Refuses a provider that costs money while the AI budget is 0. */
export function assertBudget(
  provider: AiProvider,
  env: NodeJS.ProcessEnv = process.env
) {
  const raw = (env.AI_BUDGET_EUR ?? "0").trim() || "0"
  const budget = Number(raw)
  if (!Number.isFinite(budget) || budget < 0) {
    throw new AiError(
      "ai_config_invalid",
      "AI_BUDGET_EUR must be a number >= 0"
    )
  }
  if (budget === 0 && provider.cost_eur !== 0) {
    throw new AiError(
      "ai_budget_exceeded",
      `provider ${provider.id} costs money while AI_BUDGET_EUR is 0`
    )
  }
}

/**
 * Provider from the environment: `AI_PROVIDER` empty = disabled; `fixture`
 * only when NODE_ENV is `test`; anything else is a configuration error
 * (meant to stop startup once a stage wires it).
 */
export function providerFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fixtures: Record<string, unknown> = {}
): AiProvider {
  const name = (env.AI_PROVIDER ?? "").trim()
  let provider: AiProvider
  if (!name) provider = new DisabledProvider()
  else if (name === "fixture" && env.NODE_ENV === "test")
    provider = new FixtureProvider(fixtures)
  else
    throw new AiError(
      "ai_config_invalid",
      "AI_PROVIDER: only empty (disabled) is allowed"
    )
  assertBudget(provider, env)
  return provider
}

/**
 * The only way to call a provider: guards inputs, validates the output
 * against the request schema, labels it `ai_suggested`.
 */
export async function generateGuarded<T>(
  provider: AiProvider,
  request: AiRequest<T>,
  env: NodeJS.ProcessEnv = process.env
): Promise<AiResult<T>> {
  assertBudget(provider, env)
  assertNoCustomerData(request.inputs)
  const r = await provider.generate(request)
  const parsed = request.schema.safeParse(r.output)
  if (!parsed.success) {
    throw new AiError(
      "ai_output_invalid",
      "AI output does not match the request schema"
    )
  }
  return {
    output: parsed.data,
    model: r.model,
    provider: r.provider,
    evidence: "ai_suggested",
  }
}
