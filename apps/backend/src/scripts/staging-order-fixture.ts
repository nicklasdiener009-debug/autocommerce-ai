import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { acEnvironment } from "../lib/ops/governance-port"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../lib/checkout/constants"

/**
 * STAGING ONLY (B111-04, launch-rehearsal finding F-04): creates one paid
 * order for a store WITHOUT Stripe, so the rest of the order lifecycle
 * (supplier submit in simulation, shipping, invoice, mail via the catcher)
 * can be rehearsed on the private Docker staging stack.
 *
 *   AC_STAGING_FIXTURES=1 STORE_ID=<sales channel id> VARIANT_ID=variant_... \
 *   FIXTURE_EMAIL=name@example.test [FIXTURE_QTY=1] [FIXTURE_COUNTRY=nl] \
 *   [FIXTURE_UNIT_MINOR=3995] \
 *     medusa exec ./src/scripts/staging-order-fixture.js
 *
 * How: the payment is captured through Medusa's own system provider
 * (`pp_system_default`, no network call); the payment row is then re-labelled
 * with the Stripe provider id because the supplier-order payment check
 * accepts only that provider (contract 4.4). Production code is unchanged.
 * No Stripe call, no key, no money. Refunds are NOT possible this way: they
 * go through the Stripe API (a Stripe TEST key is needed for that step).
 *
 * Guards: refuses unless AC_ENVIRONMENT is exactly "staging" and
 * AC_STAGING_FIXTURES=1; refuses with any Stripe live key in the environment.
 * Prints one line `STAGING_ORDER={...}` (IDs only, no secrets).
 */
const ID = /^[A-Za-z0-9_]{1,128}$/
const EMAIL = /^[^\s@]{1,64}@example\.test$/

export function assertStagingFixture(
  env: Record<string, string | undefined> = process.env
) {
  if (acEnvironment(env) !== "staging" || env.AC_STAGING_FIXTURES !== "1")
    throw new Error(
      "staging-order-fixture runs only with AC_ENVIRONMENT=staging and AC_STAGING_FIXTURES=1"
    )
  for (const [k, v] of Object.entries(env))
    if (/^(rk|sk)_live_/.test(v ?? "") || /^whsec_live/.test(v ?? ""))
      throw new Error(`refusing to run: ${k} looks like a live Stripe secret`)
}

export type FixtureInput = {
  store_id: string
  variant_id: string
  email: string
  quantity: number
  country: string
  unit_minor: number
}

export function parseFixtureInput(
  env: Record<string, string | undefined>
): FixtureInput {
  const quantity = Number(env.FIXTURE_QTY ?? "1")
  const unit_minor = Number(env.FIXTURE_UNIT_MINOR ?? "3995")
  const country = (env.FIXTURE_COUNTRY ?? "nl").toLowerCase()
  const i = {
    store_id: env.STORE_ID ?? "",
    variant_id: env.VARIANT_ID ?? "",
    email: env.FIXTURE_EMAIL ?? "",
    quantity,
    country,
    unit_minor,
  }
  if (
    !ID.test(i.store_id) ||
    !ID.test(i.variant_id) ||
    !EMAIL.test(i.email) ||
    !/^[a-z]{2}$/.test(country) ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > 10 ||
    !Number.isInteger(unit_minor) ||
    unit_minor < 1 ||
    unit_minor > 1_000_000
  )
    throw new Error(
      "set STORE_ID, VARIANT_ID, FIXTURE_EMAIL=<name>@example.test (optional FIXTURE_QTY 1-10, FIXTURE_COUNTRY, FIXTURE_UNIT_MINOR)"
    )
  return i
}

export default async function stagingOrderFixture({ container }: ExecArgs) {
  assertStagingFixture()
  const i = parseFixtureInput(process.env)
  const total = i.unit_minor * i.quantity
  // Medusa stores money as major units (EUR 39.95), the cents are minor.
  const major = (minor: number) => minor / 100
  const order = await container.resolve(Modules.ORDER).createOrders({
    currency_code: "eur",
    sales_channel_id: i.store_id,
    email: i.email,
    shipping_address: {
      first_name: "Test",
      last_name: "Rehearsal",
      address_1: "Teststraat 1",
      city: "Amsterdam",
      postal_code: "1011AA",
      country_code: i.country,
    },
    items: [
      {
        title: "Staging fixture item",
        variant_id: i.variant_id,
        quantity: i.quantity,
        unit_price: major(i.unit_minor),
      },
    ],
  })
  const payments = container.resolve(Modules.PAYMENT)
  const [pc] = await payments.createPaymentCollections([
    { currency_code: "eur", amount: major(total) },
  ])
  await container.resolve(ContainerRegistrationKeys.LINK).create({
    [Modules.ORDER]: { order_id: order.id },
    [Modules.PAYMENT]: { payment_collection_id: pc.id },
  })
  const session = await payments.createPaymentSession(pc.id, {
    provider_id: "pp_system_default",
    amount: major(total),
    currency_code: "eur",
    data: { staging_fixture: true },
  })
  const payment = (await payments.authorizePaymentSession(session.id, {}))!
  await payments.capturePayment({ payment_id: payment.id, amount: major(total) })
  // Re-label so the supplier-order payment check (Stripe provider only) sees it.
  const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
  await pg.raw(`update payment set provider_id = ? where id = ?`, [
    STRIPE_CHECKOUT_PROVIDER_ID,
    payment.id,
  ])
  // Order confirmation mail through the normal subscriber path.
  await container.resolve(Modules.EVENT_BUS).emit({
    name: "order.placed",
    data: { id: order.id },
  })
  console.log(
    "STAGING_ORDER=" +
      JSON.stringify({
        order_id: order.id,
        store_id: i.store_id,
        payment_id: payment.id,
        total_minor: total,
      })
  )
}
