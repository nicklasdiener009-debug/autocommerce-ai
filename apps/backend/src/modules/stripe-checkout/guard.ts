/**
 * Live-key guard (first-shopping-journey.md section 1.4 and 6).
 *
 * The store runs in Stripe TEST mode only (D-020). Any Stripe secret that is
 * not a test key makes the backend refuse to start. The error message names
 * the variable, never its value.
 */

/** Environment variables that could carry a Stripe secret key. */
export const STRIPE_KEY_ENV_NAMES = [
  "STRIPE_TEST_SECRET_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_API_KEY",
] as const

export class LiveStripeKeyError extends Error {
  constructor(name: string) {
    super(
      `${name} is not a Stripe test key. AutoCommerce runs in Stripe TEST mode only (D-020); refusing to start.`
    )
    this.name = "LiveStripeKeyError"
  }
}

/** Throws unless the key is absent or a Stripe test secret (sk_test_ / rk_test_). */
export function assertStripeTestKey(
  key: string | undefined | null,
  name = "STRIPE_TEST_SECRET_KEY"
): void {
  if (key === undefined || key === null || key === "") {
    return
  }
  const trimmed = key.trim()
  if (!(trimmed.startsWith("sk_test_") || trimmed.startsWith("rk_test_"))) {
    throw new LiveStripeKeyError(name)
  }
}

/** Checks every known Stripe key variable in the given environment. */
export function assertNoLiveStripeKeys(
  env: Record<string, string | undefined> = process.env
): void {
  for (const name of STRIPE_KEY_ENV_NAMES) {
    assertStripeTestKey(env[name], name)
  }
  // Defence in depth: a live secret pasted into any other variable.
  for (const [name, value] of Object.entries(env)) {
    if (typeof value === "string" && /^(sk|rk)_live_/.test(value.trim())) {
      throw new LiveStripeKeyError(name)
    }
  }
}
