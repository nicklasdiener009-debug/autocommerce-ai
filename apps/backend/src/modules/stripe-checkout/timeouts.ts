/**
 * Stripe call budget (B135-06, B137-07). No imports on purpose: the checkout
 * lock (lib/checkout/constants.ts) derives its lease from these numbers, and
 * tests that mock the Stripe client module still see the real values.
 */

/** Per-try timeout of every Stripe call; a call may set its own. */
export const STRIPE_TIMEOUT_MS = 20_000

/** Network retries of the shared client (stripe-node replays the same idempotency key). */
export const STRIPE_MAX_NETWORK_RETRIES = 2

/** stripe-node's cap on one backoff sleep between retries (MAX_NETWORK_RETRY_DELAY_SEC). */
export const STRIPE_MAX_RETRY_DELAY_MS = 5_000

/** Longest one Stripe call can take with the shared client: every try times out, every sleep is maximal. */
export const STRIPE_CALL_BUDGET_MS =
  (STRIPE_MAX_NETWORK_RETRIES + 1) * STRIPE_TIMEOUT_MS +
  STRIPE_MAX_NETWORK_RETRIES * STRIPE_MAX_RETRY_DELAY_MS
