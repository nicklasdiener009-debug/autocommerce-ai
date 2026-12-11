import type {
  CheckoutSessionView,
  PaymentIntentView,
  RefundView,
  StripeReadPort,
} from "./ports"

/** Refunds per `refunds.list` page (Stripe's maximum). */
export const REFUND_PAGE = 100

/**
 * The part of the `stripe` client the sync may touch: read calls only. Typed
 * narrowly so a write call (create, update, capture, cancel) does not
 * compile here.
 */
export type StripeReadClient = {
  paymentIntents: {
    retrieve(
      id: string,
      params: { expand: string[] }
    ): Promise<PaymentIntentView>
  }
  refunds: {
    list(params: {
      payment_intent: string
      limit: number
      starting_after?: string
    }): Promise<{ data: (RefundView & { id: string })[]; has_more: boolean }>
  }
  checkout: {
    sessions: { retrieve(id: string): Promise<CheckoutSessionView> }
  }
}

/** Wraps the existing Stripe client (`createStripeClient`) as a read port. */
export function stripeReader(client: StripeReadClient): StripeReadPort {
  return {
    retrievePaymentIntent: (id) =>
      client.paymentIntents.retrieve(id, {
        expand: ["latest_charge.balance_transaction"],
      }),
    async listRefunds(payment_intent) {
      const out: RefundView[] = []
      let starting_after: string | undefined
      for (;;) {
        const page = await client.refunds.list({
          payment_intent,
          limit: REFUND_PAGE,
          ...(starting_after ? { starting_after } : {}),
        })
        out.push(...page.data)
        if (!page.has_more || page.data.length === 0) return out
        starting_after = page.data[page.data.length - 1].id
      }
    },
    retrieveCheckoutSession: (id) => client.checkout.sessions.retrieve(id),
  }
}
