import type { MedusaRequest } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { STORE_LAUNCH_MODULE } from "../../../../modules/store-launch/setup"
import { isStorefrontUrl } from "../../../../modules/store-launch/rules"
import type StoreLaunchModuleService from "../../../../modules/store-launch/service"
import {
  normalizeReturnBase,
  returnSigningKeys,
  signReturnBase,
  type ReturnBaseData,
} from "../../../../modules/stripe-checkout/return-url"
import { stripeOptionsFromEnv } from "../../../../modules/stripe-checkout/client"
import {
  assertLivePaymentsForStore,
  LivePaymentsStoreError,
  LiveStripeConfigError,
  providerStripeKey,
  LiveStripeKeyError,
} from "../../../../modules/stripe-checkout/guard"
import { formatLog } from "../../../../lib/log"

/** 409 for a store whose return URL is not usable (contract section 7.2). */
export class StoreReturnUrlError extends Error {
  readonly code = "store_misconfigured"
  readonly status = 409
  constructor() {
    super("This store cannot take payments right now")
    this.name = "StoreReturnUrlError"
  }
}

/**
 * The return URL fields for the cart's payment session (AG-007-05), chosen on
 * the server from the cart's sales channel. No store profile (the demo store):
 * no fields, so the provider uses STOREFRONT_URL. A profile whose URL fails
 * validation refuses checkout start; the log carries IDs only.
 */
export async function resolveReturnBase(
  scope: MedusaRequest["scope"],
  cart: { id: string; sales_channel_id?: string | null },
  logger: { warn(m: string): void }
): Promise<ReturnBaseData | Record<string, never>> {
  const stores = cart.sales_channel_id
    ? scope.resolve<StoreLaunchModuleService | undefined>(STORE_LAUNCH_MODULE, {
        allowUnregistered: true,
      })
    : undefined
  const profile =
    stores && cart.sales_channel_id
      ? await stores.findStoreByChannel(cart.sales_channel_id)
      : null
  // B115-02: with a live Stripe key only stores on AC_LIVE_PAYMENT_STORES
  // may start checkout; the demo store (no profile) never pays live.
  try {
    // B132-08 (IR-W2-101 A3): check the request-time key AND the key the
    // provider was built with at boot, so the two can never disagree.
    for (const key of [stripeOptionsFromEnv().apiKey, providerStripeKey()]) {
      assertLivePaymentsForStore(profile?.id ?? null, key)
    }
  } catch (e) {
    // LiveStripeKeyError: stripeOptionsFromEnv refused the key under the
    // policy (IR-W2-101 L1); same 409 + log as an unlisted store, never a 500.
    if (
      e instanceof LivePaymentsStoreError ||
      e instanceof LiveStripeKeyError ||
      e instanceof LiveStripeConfigError
    ) {
      logger.warn(
        formatLog("checkout", "start.live_payments_refused", {
          cart_id: cart.id,
          store_id: profile?.id,
        })
      )
      throw new StoreReturnUrlError()
    }
    throw e
  }
  if (!profile) {
    return {}
  }
  const base = isStorefrontUrl(profile.storefront_url)
    ? normalizeReturnBase(profile.storefront_url)
    : null
  if (!base) {
    logger.warn(
      formatLog("checkout", "start.return_url_invalid", {
        cart_id: cart.id,
        store_id: profile.id,
      })
    )
    throw new StoreReturnUrlError()
  }
  const { sign } = returnSigningKeys(stripeOptionsFromEnv())
  if (!sign) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Stripe Checkout is not configured"
    )
  }
  return signReturnBase(sign, cart.id, base)
}
