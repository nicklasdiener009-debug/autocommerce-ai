import type Stripe from "stripe"
import {
  AbstractPaymentProvider,
  MedusaError,
  PaymentActions,
  PaymentSessionStatus,
} from "@medusajs/framework/utils"
import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  Logger,
  ProviderWebhookPayload,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  WebhookActionResult,
} from "@medusajs/framework/types"
import { createStripeClient, type StripeCheckoutOptions } from "./client"
import {
  assertStripeKeyAllowed,
  isLiveStripeSecret,
  recordProviderStripeKey,
} from "./guard"
import { toCents } from "./money"
import { verifyStripeEventAny, WORKER_TOLERANCE_SECONDS } from "./signature"
import {
  checkoutOutcome,
  mapStripeEvent,
  type CheckoutOutcome,
} from "./webhook"
import { formatLog } from "./log"
import { paymentInFlight, paymentPendingError } from "./errors"
import {
  returnSigningKeys,
  signReturnBase,
  verifyReturnBase,
  type ReturnBaseData,
} from "./return-url"

/**
 * Stripe-hosted Checkout payment provider (first-shopping-journey.md section 6).
 * Identifier `stripe-checkout`, registered with id `stripe-checkout`, so the
 * Medusa provider id is `pp_stripe-checkout_stripe-checkout`.
 */

/** What the Medusa payment session `data` holds after initiatePayment. */
export type CheckoutSessionData = {
  session_id: string
  order_ref: string
  locale: "nl" | "de"
  checkout_session_id: string
  checkout_url: string
  amount_cents: number
  currency: "eur"
  expires_at: number
  /** Store return URL and its HMAC, when the cart's store has a profile. */
  return_base?: string
  return_sig?: string
}

export const CHECKOUT_SESSION_MINUTES = 31
const SUPPORTED_LOCALES = ["nl", "de"] as const
const SESSION_ID = /^payses_[0-9A-Z]{26}$/
const CART_ID = /^cart_[0-9A-Z]{26}$/
const ORDER_REF = /^[A-Za-z0-9_-]{22}$/

type ReturnTo = { base: string; signed?: ReturnBaseData }

type InjectedDependencies = { logger: Logger }

const OUTCOME_STATUS: Record<CheckoutOutcome, PaymentSessionStatus> = {
  captured: PaymentSessionStatus.CAPTURED,
  pending_authorization: PaymentSessionStatus.PENDING_AUTHORIZATION,
  pending: PaymentSessionStatus.PENDING,
  canceled: PaymentSessionStatus.CANCELED,
  failed: PaymentSessionStatus.ERROR,
  error: PaymentSessionStatus.ERROR,
}

class StripeCheckoutProviderService extends AbstractPaymentProvider<StripeCheckoutOptions> {
  static identifier = "stripe-checkout"

  protected readonly logger_: Logger
  protected readonly options_: StripeCheckoutOptions
  protected readonly stripe_: Stripe | null

  static validateOptions(options: Record<string, unknown>): void {
    assertStripeKeyAllowed(options.apiKey as string | undefined)
    if (options.storefrontUrl !== undefined) {
      const url = new URL(String(options.storefrontUrl))
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "storefrontUrl must be an http(s) URL"
        )
      }
    }
  }

  constructor(container: InjectedDependencies, options: StripeCheckoutOptions) {
    super(container, options)
    this.logger_ = container.logger
    this.options_ = options
    this.stripe_ = createStripeClient(options)
    // B132-08 (IR-W2-101 A3): checkout start also checks this key.
    recordProviderStripeKey(options.apiKey)
  }

  protected keyName(): string {
    return isLiveStripeSecret(this.options_.apiKey)
      ? "STRIPE_LIVE_SECRET_KEY"
      : "STRIPE_TEST_SECRET_KEY"
  }

  protected client(): Stripe {
    // B119-10 (IR-W2-101 I-1): every Stripe call (create, retrieve, expire)
    // goes through here, so the live policy is re-checked before each one.
    assertStripeKeyAllowed(this.options_.apiKey, this.keyName())
    if (!this.stripe_) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Stripe Checkout is not configured (STRIPE_TEST_SECRET_KEY missing)"
      )
    }
    return this.stripe_
  }

  protected info(event: string, fields: Record<string, unknown>) {
    this.logger_.info(formatLog("stripe-checkout", event, fields))
  }

  protected warn(event: string, fields: Record<string, unknown>) {
    this.logger_.warn(formatLog("stripe-checkout", event, fields))
  }

  protected storefrontUrl(): string {
    const url = this.options_.storefrontUrl
    if (!url) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Stripe Checkout is not configured (STOREFRONT_URL missing)"
      )
    }
    return url.replace(/\/+$/, "")
  }

  /**
   * The return URL base for a session (AG-007-05). Without return fields the
   * cart has no store profile and STOREFRONT_URL applies. With them, only a
   * base the checkout start route signed for this cart is accepted: anything
   * else is refused, never silently replaced.
   */
  protected returnBase(
    cartId: unknown,
    data: Record<string, unknown>
  ): ReturnTo {
    const base = data.return_base
    const sig = data.return_sig
    if (base === undefined && sig === undefined) {
      return { base: this.storefrontUrl() }
    }
    const keys = returnSigningKeys(this.options_)
    if (!verifyReturnBase(keys.verify, cartId, base, sig)) {
      this.warn("checkout_session.return_url_refused", {
        payment_session_id: data.session_id,
        order_ref: data.order_ref,
      })
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Return URL was not issued by the checkout start route"
      )
    }
    // Re-signed with the current key, so a session verified with the
    // previous key during a rotation carries the current signature onward.
    return {
      base: base as string,
      signed: signReturnBase(
        keys.sign as string,
        cartId as string,
        base as string
      ),
    }
  }

  protected async createCheckoutSession(input: {
    sessionId: string
    orderRef: string
    locale: "nl" | "de"
    email?: string
    cents: number
    /** 0 on initiatePayment, +1 on every updatePayment (B-05). */
    revision?: number
    /** From returnBase(). */
    returnTo: ReturnTo
  }): Promise<CheckoutSessionData> {
    const { sessionId, orderRef, locale, email, cents } = input
    const revision = input.revision ?? 0
    const expiresAt =
      Math.floor(Date.now() / 1000) + CHECKOUT_SESSION_MINUTES * 60
    const base = input.returnTo.base
    const query = `ref=${encodeURIComponent(orderRef)}`

    // B119-10 (IR-W2-101 H1): re-check the key against the live policy
    // BEFORE any Stripe call, so a live Checkout Session is never created
    // while the payment paths are TEST-only (guard.ts LIVE_PAYMENT_PATHS_READY).
    assertStripeKeyAllowed(this.options_.apiKey, this.keyName())
    // B132-08 (IR-W2-101 L2): provider-side store check. A live session needs
    // a return base signed by the checkout start route (which ran the
    // per-store allowlist); the STOREFRONT_URL fallback (demo store, or a
    // core workflow that skipped the start route) never pays live.
    if (isLiveStripeSecret(this.options_.apiKey) && !input.returnTo.signed) {
      this.warn("checkout_session.live_without_store", {
        payment_session_id: sessionId,
        order_ref: orderRef,
      })
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "This store cannot take payments right now"
      )
    }
    const client = this.client()
    const session = await client.checkout.sessions.create(
      {
        mode: "payment",
        currency: "eur",
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: "eur",
              unit_amount: cents,
              product_data: { name: "AutoCommerce demo order" },
            },
          },
        ],
        metadata: {
          session_id: sessionId,
          amount_cents: String(cents),
          order_ref: orderRef,
        },
        payment_intent_data: {
          metadata: { session_id: sessionId, order_ref: orderRef },
        },
        client_reference_id: orderRef,
        ...(email ? { customer_email: email } : {}),
        locale,
        success_url: `${base}/${locale}/checkout/return?${query}`,
        cancel_url: `${base}/${locale}/checkout/cancelled?${query}`,
        expires_at: expiresAt,
      },
      {
        // Session ID + amount (contract); updates add the revision so an
        // amount going A -> B -> A never replays the first, expired session.
        idempotencyKey:
          revision > 0
            ? `ac-checkout:${sessionId}:${cents}:r${revision}`
            : `ac-checkout:${sessionId}:${cents}`,
      }
    )

    if (!session.url || session.livemode !== false) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "Stripe returned an unusable Checkout Session"
      )
    }
    this.info("checkout_session.created", {
      payment_session_id: sessionId,
      order_ref: orderRef,
      checkout_session_id: session.id,
    })
    return {
      session_id: sessionId,
      order_ref: orderRef,
      locale,
      checkout_session_id: session.id,
      checkout_url: session.url,
      amount_cents: cents,
      currency: "eur",
      expires_at: session.expires_at ?? expiresAt,
      ...(input.returnTo.signed ?? {}),
    }
  }

  /**
   * Medusa passes { amount, currency_code, data, context }. The start route
   * puts cart_id, order_ref, email and locale into data; Medusa adds
   * data.session_id (the payment session ID).
   */
  async initiatePayment(
    input: InitiatePaymentInput
  ): Promise<InitiatePaymentOutput> {
    const data = (input.data ?? {}) as Record<string, unknown>
    if (String(input.currency_code).toLowerCase() !== "eur") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Only EUR is supported"
      )
    }
    const sessionId = String(data.session_id ?? "")
    const cartId = String(data.cart_id ?? "")
    const orderRef = String(data.order_ref ?? "")
    const locale = String(data.locale ?? "") as "nl" | "de"
    if (
      !SESSION_ID.test(sessionId) ||
      !CART_ID.test(cartId) ||
      !ORDER_REF.test(orderRef)
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Checkout sessions are created by the checkout start route only"
      )
    }
    if (!SUPPORTED_LOCALES.includes(locale)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Unsupported locale"
      )
    }
    const cents = toCents(input.amount as never)
    if (!Number.isSafeInteger(cents) || cents <= 0) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Amount must be positive"
      )
    }
    const email = typeof data.email === "string" ? data.email : undefined
    const returnTo = this.returnBase(cartId, data)
    const sessionData = await this.createCheckoutSession({
      sessionId,
      orderRef,
      locale,
      email,
      cents,
      returnTo,
    })
    return {
      id: sessionData.checkout_session_id,
      status: PaymentSessionStatus.PENDING,
      // Medusa stores { ...input.data, ...this.data }: `email: undefined`
      // keeps the email out of the stored session data.
      data: { ...sessionData, cart_id: cartId, email: undefined },
    }
  }

  protected async retrieveSession(data: Record<string, unknown> | undefined) {
    const id = data?.checkout_session_id
    if (typeof id !== "string" || !/^cs_(test_)?[A-Za-z0-9]+$/.test(id)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "No Checkout Session on payment"
      )
    }
    return await this.client().checkout.sessions.retrieve(id, {
      expand: ["payment_intent"],
    })
  }

  protected outcomeFor(
    session: Stripe.Checkout.Session,
    data: Record<string, unknown>
  ) {
    const outcome = checkoutOutcome(session, {
      session_id: data.session_id,
      amount_cents: data.amount_cents,
    })
    if (outcome === "error") {
      this.warn("payment.amount_mismatch", {
        payment_session_id: data.session_id,
        order_ref: data.order_ref,
        checkout_session_id: session.id,
      })
    }
    return outcome
  }

  async authorizePayment(
    input: AuthorizePaymentInput
  ): Promise<AuthorizePaymentOutput> {
    const data = (input.data ?? {}) as Record<string, unknown>
    const session = await this.retrieveSession(data)
    const outcome = this.outcomeFor(session, data)
    const pi = session.payment_intent
    const paymentIntentId = typeof pi === "string" ? pi : pi?.id
    return {
      status: OUTCOME_STATUS[outcome],
      data: {
        ...data,
        ...(paymentIntentId ? { payment_intent_id: paymentIntentId } : {}),
      },
    }
  }

  async getPaymentStatus(
    input: GetPaymentStatusInput
  ): Promise<GetPaymentStatusOutput> {
    const data = (input.data ?? {}) as Record<string, unknown>
    const session = await this.retrieveSession(data)
    return { status: OUTCOME_STATUS[this.outcomeFor(session, data)], data }
  }

  /** Checkout Sessions in mode=payment capture automatically; nothing to do. */
  async capturePayment(
    input: CapturePaymentInput
  ): Promise<CapturePaymentOutput> {
    return { data: input.data ?? {} }
  }

  /**
   * Expires the Checkout Session behind a Medusa payment session that is
   * deleted, canceled or replaced, so a stale amount can never be paid.
   *
   * Stricter than "expire": when Stripe says the session is complete and paid
   * (or an async payment is still processing), this throws. Deleting the Medusa
   * session then would orphan a real payment, so Medusa keeps the session and
   * rejects the cart change instead. If Stripe cannot be reached it also throws,
   * because nobody can prove the session is unpaid.
   */
  protected async expireOrRefuse(
    data: Record<string, unknown> | undefined,
    reason: string
  ) {
    const id = data?.checkout_session_id
    if (typeof id !== "string" || !id.startsWith("cs_")) {
      return
    }
    const fields = {
      checkout_session_id: id,
      payment_session_id: data?.session_id,
      order_ref: data?.order_ref,
      reason,
    }
    const stripe = this.client()
    let session = await stripe.checkout.sessions.retrieve(id, {
      expand: ["payment_intent"],
    })
    if (session.status === "open") {
      try {
        await stripe.checkout.sessions.expire(id)
        this.info("checkout_session.expired_by_backend", fields)
        return
      } catch {
        // Lost a race with the customer paying: look again.
        session = await stripe.checkout.sessions.retrieve(id, {
          expand: ["payment_intent"],
        })
      }
    }
    if (session.status === "expired") {
      return
    }
    if (!paymentInFlight(session)) {
      return
    }
    this.warn("checkout_session.already_complete", fields)
    throw paymentPendingError()
  }

  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    try {
      await this.expireOrRefuse(input.data, "cancel")
    } catch {
      // Medusa cancels after a failed authorization. A completed Checkout
      // Session cannot be canceled; it needs manual handling.
      this.warn("payment.refund_required", {
        payment_session_id: input.data?.session_id,
        order_ref: input.data?.order_ref,
        checkout_session_id: input.data?.checkout_session_id,
        reason: "cancel_after_payment",
      })
    }
    return { data: input.data ?? {} }
  }

  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    await this.expireOrRefuse(input.data, "delete")
    return { data: input.data ?? {} }
  }

  /** No refunds are automated (owner prompt 5.2; market-and-checkout-rules.md). */
  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    this.warn("payment.refund_required", {
      payment_session_id: input.data?.session_id,
      order_ref: input.data?.order_ref,
      checkout_session_id: input.data?.checkout_session_id,
    })
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Refunds are not automated in the AutoCommerce test store"
    )
  }

  async retrievePayment(
    input: RetrievePaymentInput
  ): Promise<RetrievePaymentOutput> {
    const data = (input.data ?? {}) as Record<string, unknown>
    const session = await this.retrieveSession(data)
    return {
      data: {
        ...data,
        stripe_status: session.status,
        stripe_payment_status: session.payment_status,
      },
    }
  }

  /**
   * Medusa normally deletes and recreates sessions when a cart total changes.
   * If it updates one instead, a changed amount expires the old Checkout
   * Session and opens a new one.
   */
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    const data = (input.data ?? {}) as Record<string, unknown>
    const cents = toCents(input.amount as never)
    if (
      String(data.amount_cents) === String(cents) &&
      data.checkout_session_id
    ) {
      return { data, status: PaymentSessionStatus.PENDING }
    }
    // Checked before the old session is expired, so a refusal changes nothing.
    const returnTo = this.returnBase(data.cart_id, data)
    await this.expireOrRefuse(data, "amount_changed")
    const locale = String(data.locale ?? "") as "nl" | "de"
    if (
      !SUPPORTED_LOCALES.includes(locale) ||
      !ORDER_REF.test(String(data.order_ref))
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid session data"
      )
    }
    const revision = (Number(data.revision) || 0) + 1
    const sessionData = await this.createCheckoutSession({
      sessionId: String(data.session_id),
      orderRef: String(data.order_ref),
      locale,
      cents,
      revision,
      returnTo,
    })
    return {
      data: { ...data, ...sessionData, revision },
      status: PaymentSessionStatus.PENDING,
    }
  }

  /** Runs in the worker (Medusa's payment-webhook subscriber). */
  async getWebhookActionAndData(
    payload: ProviderWebhookPayload["payload"]
  ): Promise<WebhookActionResult> {
    let event: Stripe.Event
    try {
      event = verifyStripeEventAny(
        payload.rawData as Buffer | string,
        (payload.headers ?? {})["stripe-signature"] as string | undefined,
        [this.options_.webhookSecret, this.options_.webhookSecretPrevious],
        WORKER_TOLERANCE_SECONDS
      )
    } catch {
      this.warn("webhook.signature_invalid", {})
      return { action: PaymentActions.NOT_SUPPORTED }
    }

    const mapped = mapStripeEvent(event)
    const fields = {
      event_id: event.id,
      event_type: event.type,
      payment_session_id: mapped.session_id,
      order_ref: mapped.order_ref,
    }
    if (mapped.reason === "amount_mismatch") {
      this.warn("payment.amount_mismatch", fields)
    } else {
      this.info(`webhook.${mapped.action}`, {
        ...fields,
        reason: mapped.reason,
      })
    }

    switch (mapped.action) {
      case "captured":
        return {
          action: PaymentActions.SUCCESSFUL,
          data: { session_id: mapped.session_id!, amount: mapped.amount! },
        }
      case "failed":
        return {
          action: PaymentActions.FAILED,
          data: { session_id: mapped.session_id!, amount: 0 },
        }
      case "canceled":
        return {
          action: PaymentActions.CANCELED,
          data: { session_id: mapped.session_id!, amount: 0 },
        }
      default:
        return { action: PaymentActions.NOT_SUPPORTED }
    }
  }
}

export default StripeCheckoutProviderService
