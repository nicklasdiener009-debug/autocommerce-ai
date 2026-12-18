/**
 * Live-key guard (first-shopping-journey.md section 1.4 and 6; B115-02).
 *
 * The store runs in Stripe TEST mode (D-020). A Stripe live key (sk_live_,
 * rk_live_ or pk_live_) makes the backend refuse to start unless EVERY
 * condition of the live-payments policy holds (fail closed):
 *
 *   1. AC_ALLOW_LIVE_PAYMENTS is exactly "true";
 *   2. AC_LIVE_PAYMENT_STORES (the per-store flag) lists one or more store
 *      profile ids (acstore_...), comma separated, and nothing else;
 *   3. NODE_ENV is exactly "production" (never test, staging or development);
 *   4. AC_ENVIRONMENT is exactly "production" (never staging or test).
 *
 * Even then, checkout start refuses a cart whose store is not on the list
 * (`assertLivePaymentsForStore`). Error messages and logs name variables and
 * reason codes, never a key value. Default: nothing set, test mode only.
 *
 * B119-10 (IR-W2-101 H1): the payment paths are still TEST-only (provider
 * livemode check, webhook livemode refusal, refunds need sk_test_, session
 * reuse, analytics). Until they are made mode-aware, LIVE_PAYMENT_PATHS_READY
 * is false and the policy refuses every live key with reason
 * live_paths_not_ready, so no live Checkout Session can ever be created.
 * Flipping it needs those paths, their tests and a decision record (D-020).
 */
import { formatLog } from "../../lib/log"

/** Environment variables that could carry a Stripe secret key. */
export const STRIPE_KEY_ENV_NAMES = [
  "STRIPE_TEST_SECRET_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_API_KEY",
] as const

export const LIVE_PAYMENTS_FLAG_ENV = "AC_ALLOW_LIVE_PAYMENTS"
export const LIVE_PAYMENT_STORES_ENV = "AC_LIVE_PAYMENT_STORES"

/**
 * Code gate (not configuration): false while any payment path is TEST-only.
 * Never read from the environment.
 */
export const LIVE_PAYMENT_PATHS_READY = false

const LIVE_ANY = /^(sk|rk|pk)_live_/
const LIVE_SECRET = /^(sk|rk)_live_/
const TEST_SECRET = /^(sk|rk)_test_/
const STORE_ID = /^acstore_[A-Za-z0-9]{1,64}$/

export type LivePaymentsRefusal =
  | "flag_not_true"
  | "store_flag_missing"
  | "store_flag_invalid"
  | "node_env_not_production"
  | "ac_environment_not_production"
  | "live_paths_not_ready"

export type LivePaymentsDecision =
  | { allowed: true; stores: ReadonlySet<string> }
  | { allowed: false; reasons: LivePaymentsRefusal[] }

type Env = Record<string, string | undefined>

export class LiveStripeKeyError extends Error {
  constructor(name: string, reasons: readonly string[] = []) {
    super(
      `${name} is not a Stripe test key. AutoCommerce runs in Stripe TEST mode only (D-020)` +
        (reasons.length
          ? ` unless live payments are explicitly allowed (refused: ${reasons.join(", ")})`
          : "") +
        "; refusing to start."
    )
    this.name = "LiveStripeKeyError"
  }
}

/** True for any Stripe live key (secret, restricted or publishable). */
export function isLiveStripeKey(value: unknown): boolean {
  return typeof value === "string" && LIVE_ANY.test(value.trim())
}

/** True for a Stripe live secret or restricted key. */
export function isLiveStripeSecret(value: unknown): boolean {
  return typeof value === "string" && LIVE_SECRET.test(value.trim())
}

/**
 * The operator conditions alone (environment), without the code gate. Used by
 * tests and preflight-style reporting; never enough to allow live payments.
 */
export function livePolicyDecision(
  env: Env = process.env
): LivePaymentsDecision {
  const reasons: LivePaymentsRefusal[] = []
  if (env[LIVE_PAYMENTS_FLAG_ENV] !== "true") {
    reasons.push("flag_not_true")
  }
  const raw = (env[LIVE_PAYMENT_STORES_ENV] ?? "").trim()
  const stores = new Set<string>()
  if (raw === "") {
    reasons.push("store_flag_missing")
  } else {
    const entries = raw.split(",").map((s) => s.trim())
    if (entries.some((s) => !STORE_ID.test(s))) {
      reasons.push("store_flag_invalid")
    } else {
      entries.forEach((s) => stores.add(s))
    }
  }
  if (env.NODE_ENV !== "production") {
    reasons.push("node_env_not_production")
  }
  if (env.AC_ENVIRONMENT !== "production") {
    reasons.push("ac_environment_not_production")
  }
  return reasons.length
    ? { allowed: false, reasons }
    : { allowed: true, stores }
}

/**
 * Evaluates the live-payments policy. Every operator condition must hold AND
 * the code gate must be open (`pathsReady`, default LIVE_PAYMENT_PATHS_READY).
 */
export function livePaymentsDecision(
  env: Env = process.env,
  pathsReady: boolean = LIVE_PAYMENT_PATHS_READY
): LivePaymentsDecision {
  const policy = livePolicyDecision(env)
  if (pathsReady) {
    return policy
  }
  return {
    allowed: false,
    reasons: [
      ...(policy.allowed ? [] : policy.reasons),
      "live_paths_not_ready",
    ],
  }
}

/**
 * Throws unless the key is absent, a Stripe test secret (sk_test_/rk_test_),
 * or a live secret (sk_live_/rk_live_) while the live-payments policy allows
 * it. Publishable keys and anything else in a secret variable are refused.
 */
export function assertStripeKeyAllowed(
  key: string | undefined | null,
  name = "STRIPE_TEST_SECRET_KEY",
  env: Env = process.env,
  pathsReady: boolean = LIVE_PAYMENT_PATHS_READY
): void {
  if (key === undefined || key === null || key === "") {
    return
  }
  const trimmed = key.trim()
  if (TEST_SECRET.test(trimmed)) {
    return
  }
  if (LIVE_SECRET.test(trimmed)) {
    const decision = livePaymentsDecision(env, pathsReady)
    if (decision.allowed) {
      return
    }
    throw new LiveStripeKeyError(name, decision.reasons)
  }
  throw new LiveStripeKeyError(name)
}

/** Strict test-only check: refuses every non-test key, whatever the policy. */
export function assertStripeTestKey(
  key: string | undefined | null,
  name = "STRIPE_TEST_SECRET_KEY"
): void {
  if (key === undefined || key === null || key === "") {
    return
  }
  if (!TEST_SECRET.test(key.trim())) {
    throw new LiveStripeKeyError(name)
  }
}

/**
 * Strict scan (read-only tools such as analytics): any live key anywhere in
 * the environment throws, whatever the live-payments policy says.
 */
export function assertNoLiveStripeKeys(env: Env = process.env): void {
  for (const name of STRIPE_KEY_ENV_NAMES) {
    assertStripeTestKey(env[name], name)
  }
  // Defence in depth: a live key pasted into any other variable.
  for (const [name, value] of Object.entries(env)) {
    if (isLiveStripeKey(value)) {
      throw new LiveStripeKeyError(name)
    }
  }
}

type BootLogger = { error(m: string): void; warn(m: string): void }

/**
 * Boot guard (medusa-config.ts). Returns "test" when no live key is present.
 * A live key without the full policy stops startup with a loud error line;
 * an allowed live key starts in "live" mode with a loud warning line.
 */
export function assertStripeKeysForBoot(
  env: Env = process.env,
  logger: BootLogger = console,
  pathsReady: boolean = LIVE_PAYMENT_PATHS_READY
): "test" | "live" {
  const liveNames = Object.entries(env)
    .filter(([, value]) => isLiveStripeKey(value))
    .map(([name]) => name)
    .sort()
  if (liveNames.length === 0) {
    for (const name of STRIPE_KEY_ENV_NAMES) {
      assertStripeKeyAllowed(env[name], name, env, pathsReady)
    }
    return "test"
  }
  const decision = livePaymentsDecision(env, pathsReady)
  if (!decision.allowed) {
    logger.error(
      formatLog("stripe-guard", "boot.live_key_refused", {
        variables: liveNames.join(":"),
        reasons: decision.reasons.join(":"),
      })
    )
    throw new LiveStripeKeyError(liveNames[0], decision.reasons)
  }
  for (const name of STRIPE_KEY_ENV_NAMES) {
    assertStripeKeyAllowed(env[name], name, env, pathsReady)
  }
  logger.warn(
    formatLog("stripe-guard", "boot.LIVE_PAYMENTS_ENABLED", {
      variables: liveNames.join(":"),
      stores: [...decision.stores].join(":"),
    })
  )
  return "live"
}

export class LivePaymentsStoreError extends Error {
  readonly code = "store_misconfigured"
  readonly status = 409
  constructor() {
    super("This store cannot take payments right now")
    this.name = "LivePaymentsStoreError"
  }
}

/**
 * Checkout start: with a live secret key, the cart's store must be on the
 * per-store list and the policy must still hold. A cart without a store
 * profile (demo store) never pays live. Test keys pass unchanged.
 */
export function assertLivePaymentsForStore(
  storeId: string | null | undefined,
  apiKey: string | undefined | null,
  env: Env = process.env,
  pathsReady: boolean = LIVE_PAYMENT_PATHS_READY
): void {
  if (!isLiveStripeSecret(apiKey)) {
    return
  }
  const decision = livePaymentsDecision(env, pathsReady)
  if (!decision.allowed || !storeId || !decision.stores.has(storeId)) {
    throw new LivePaymentsStoreError()
  }
}
