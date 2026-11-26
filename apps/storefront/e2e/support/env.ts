// Runtime settings for the E2E suite. All values come from the environment
// (set by .github/workflows/e2e.yml or by hand locally); nothing secret is
// read here: the Stripe key stays with the backend and the Stripe CLI.
export const STOREFRONT_URL =
  process.env.E2E_STOREFRONT_URL ?? "http://localhost:8000"
export const BACKEND_URL =
  process.env.E2E_BACKEND_URL ??
  process.env.MEDUSA_BACKEND_URL ??
  "http://localhost:9000"
export const PUBLISHABLE_KEY =
  process.env.E2E_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ??
  ""

/** True when the run can reach real Stripe test mode (CI with the secret). */
export const STRIPE_ENABLED = process.env.E2E_STRIPE === "1"

export type Locale = "nl" | "de"

/** Markets from first-shopping-journey.md section 2. */
export const MARKETS: Record<
  Locale,
  { region: string; country: string; city: string; postal: string }
> = {
  nl: {
    region: "Nederland",
    country: "nl",
    city: "Utrecht",
    postal: "3511 AA",
  },
  de: { region: "Deutschland", country: "de", city: "Berlin", postal: "10115" },
}

/** Stripe test cards (https://docs.stripe.com/testing). Test mode only. */
export const CARDS = {
  success: "4242 4242 4242 4242",
  declined: "4000 0000 0000 0002",
} as const
