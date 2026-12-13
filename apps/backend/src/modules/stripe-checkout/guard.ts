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
 *
 * B132-08 (IR-W2-101 lows): a live secret key is read only from
 * STRIPE_LIVE_SECRET_KEY; STRIPE_TEST_SECRET_KEY is strictly test whatever the
 * policy (L8). Boot reports "live" only when that provider key is live (L6),
 * and live mode also needs its own STRIPE_LIVE_WEBHOOK_SECRET, distinct from
 * the test STRIPE_WEBHOOK_SECRET (L7). Checkout start checks both the
 * request-time key and the key the provider was built with (A3).
 */
import { formatLog } from "../../lib/log"

/** Environment variables that could carry a Stripe secret key. */
export const STRIPE_KEY_ENV_NAMES = [
  "STRIPE_TEST_SECRET_KEY",
  "STRIPE_LIVE_SECRET_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_API_KEY",
] as const

export const LIVE_PAYMENTS_FLAG_ENV = "AC_ALLOW_LIVE_PAYMENTS"
export const LIVE_PAYMENT_STORES_ENV = "AC_LIVE_PAYMENT_STORES"
/** Strictly test (sk_test_/rk_test_); a live key here never boots (L8). */
export const STRIPE_TEST_KEY_ENV = "STRIPE_TEST_SECRET_KEY"
/** The only variable a live secret key is read from (L8). */
export const STRIPE_LIVE_KEY_ENV = "STRIPE_LIVE_SECRET_KEY"
/** Webhook signing secret used in test mode. */
export const STRIPE_WEBHOOK_SECRET_ENV = "STRIPE_WEBHOOK_SECRET"
/** Webhook signing secret used in live mode only (L7). */
export const STRIPE_LIVE_WEBHOOK_SECRET_ENV = "STRIPE_LIVE_WEBHOOK_SECRET"

/**
 * Code gate (not configuration): false while any payment path is TEST-only.
 * Never read from the environment.
 */
export const LIVE_PAYMENT_PATHS_READY = false

const LIVE_ANY = /^(sk|rk|pk)_live_/
/**
 * Unanchored scan for the boot and strict checks (IR-W2-101 info 11): a live
 * key wrapped in quotes or embedded in a longer value is still found.
 */
const LIVE_ANY_EMBEDDED = /(?:^|[^A-Za-z0-9_])(sk|rk|pk)_live_/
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

/** True when a live key appears anywhere in the value (boot scan). */
export function containsLiveStripeKey(value: unknown): boolean {
  return typeof value === "string" && LIVE_ANY_EMBEDDED.test(value)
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
    if (containsLiveStripeKey(value)) {
      throw new LiveStripeKeyError(name)
    }
  }
}

/** Live-mode configuration error that is not about a key value (L7, L8). */
export class LiveStripeConfigError extends Error {
  constructor(
    readonly variable: string,
    readonly reason: string
  ) {
    super(
      `${variable}: live Stripe configuration refused (${reason}); refusing to start.`
    )
    this.name = "LiveStripeConfigError"
  }
}

/**
 * The key the provider charges with (L8): STRIPE_LIVE_SECRET_KEY when set,
 * else STRIPE_TEST_SECRET_KEY. Each variable is checked for its own mode:
 * the test variable never carries a live key and the live variable never a
 * test key, and a live key still needs the full policy.
 */
export function activeStripeKey(
  env: Env = process.env,
  pathsReady: boolean = LIVE_PAYMENT_PATHS_READY
): {
  name: string
  key: string | undefined
} {
  const test = env[STRIPE_TEST_KEY_ENV] || undefined
  assertStripeTestKey(test, STRIPE_TEST_KEY_ENV)
  const live = env[STRIPE_LIVE_KEY_ENV] || undefined
  if (live === undefined) {
    return { name: STRIPE_TEST_KEY_ENV, key: test }
  }
  if (!isLiveStripeSecret(live)) {
    throw new LiveStripeConfigError(STRIPE_LIVE_KEY_ENV, "not_a_live_secret")
  }
  assertStripeKeyAllowed(live, STRIPE_LIVE_KEY_ENV, env, pathsReady)
  return { name: STRIPE_LIVE_KEY_ENV, key: live }
}

/**
 * Webhook signing secret for the active mode (L7). With a live provider key
 * only STRIPE_LIVE_WEBHOOK_SECRET counts; it never falls back to the test
 * secret, so a live event can never be verified with a `stripe listen` secret.
 */
export function stripeWebhookSecret(
  env: Env = process.env
): string | undefined {
  if (isLiveStripeSecret(env[STRIPE_LIVE_KEY_ENV])) {
    return env[STRIPE_LIVE_WEBHOOK_SECRET_ENV] || undefined
  }
  return env[STRIPE_WEBHOOK_SECRET_ENV] || undefined
}

/**
 * Rotation secret (B138-02), verify-only. Test mode only: live mode has its
 * own secret (L7) and no rotation variable yet, so the test-mode previous
 * secret must never verify a live event. [B143-01 merge of B132-08 + B138-02]
 */
export function stripeWebhookSecretPrevious(
  env: Env = process.env
): string | undefined {
  if (isLiveStripeSecret(env[STRIPE_LIVE_KEY_ENV])) return undefined
  return env.STRIPE_WEBHOOK_SECRET_PREVIOUS || undefined
}

/** Boot check for live mode: its own, distinct webhook secret (L7). */
function assertLiveWebhookSecret(env: Env): void {
  const live = (env[STRIPE_LIVE_WEBHOOK_SECRET_ENV] ?? "").trim()
  if (!live.startsWith("whsec_")) {
    throw new LiveStripeConfigError(
      STRIPE_LIVE_WEBHOOK_SECRET_ENV,
      "live_webhook_secret_missing"
    )
  }
  if (live === (env[STRIPE_WEBHOOK_SECRET_ENV] ?? "").trim()) {
    throw new LiveStripeConfigError(
      STRIPE_LIVE_WEBHOOK_SECRET_ENV,
      "live_webhook_secret_same_as_test"
    )
  }
}

type BootLogger = { error(m: string): void; warn(m: string): void }

/**
 * IR-W2-133 L1: a refused live configuration stops boot with a log line too,
 * like every other boot refusal (names only, never values).
 */
function loggedConfigCheck<T>(logger: BootLogger, check: () => T): T {
  try {
    return check()
  } catch (e) {
    if (e instanceof LiveStripeConfigError) {
      logger.error(
        formatLog("stripe-guard", "boot.live_config_refused", {
          variables: e.variable,
          reasons: e.reason,
        })
      )
    }
    throw e
  }
}

/**
 * Boot guard (medusa-config.ts). Returns "test" when no live key is present.
 * A live key without the full policy stops startup with a loud error line.
 * With the policy, boot is "live" only when the provider key
 * (STRIPE_LIVE_SECRET_KEY) is a live secret and its own webhook secret is set
 * (L6, L7); live keys in other variables are only reported as unused.
 */
export function assertStripeKeysForBoot(
  env: Env = process.env,
  logger: BootLogger = console,
  pathsReady: boolean = LIVE_PAYMENT_PATHS_READY
): "test" | "live" {
  const liveNames = Object.entries(env)
    .filter(([, value]) => containsLiveStripeKey(value))
    .map(([name]) => name)
    .sort()
  if (liveNames.length === 0) {
    for (const name of STRIPE_KEY_ENV_NAMES) {
      assertStripeKeyAllowed(env[name], name, env, pathsReady)
    }
    loggedConfigCheck(logger, () => activeStripeKey(env, pathsReady))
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
  // L8: even under the full policy the test variable is strictly test.
  if (containsLiveStripeKey(env[STRIPE_TEST_KEY_ENV])) {
    logger.error(
      formatLog("stripe-guard", "boot.live_key_refused", {
        variables: liveNames.join(":"),
        reasons: "live_key_in_test_variable",
      })
    )
    throw new LiveStripeKeyError(STRIPE_TEST_KEY_ENV, [
      "live_key_in_test_variable",
    ])
  }
  for (const name of STRIPE_KEY_ENV_NAMES) {
    assertStripeKeyAllowed(env[name], name, env, pathsReady)
  }
  const active = loggedConfigCheck(logger, () =>
    activeStripeKey(env, pathsReady)
  )
  const unused = liveNames.filter((n) => n !== STRIPE_LIVE_KEY_ENV)
  if (unused.length) {
    logger.warn(
      formatLog("stripe-guard", "boot.live_keys_unused", {
        variables: unused.join(":"),
      })
    )
  }
  if (!isLiveStripeSecret(active.key)) {
    // L6: the provider charges with a test key, so payments are NOT live.
    return "test"
  }
  loggedConfigCheck(logger, () => assertLiveWebhookSecret(env))
  logger.warn(
    formatLog("stripe-guard", "boot.LIVE_PAYMENTS_ENABLED", {
      variables: STRIPE_LIVE_KEY_ENV,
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

let providerKey: string | undefined

/** Called by the provider with the key it was built with (A3). */
export function recordProviderStripeKey(key: string | undefined): void {
  providerKey = key
}

/** The key the provider was built with, if a provider exists (A3). */
export function providerStripeKey(): string | undefined {
  return providerKey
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
