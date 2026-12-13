/**
 * B149-02: compile-time contract with the Stripe SDK (23.x). Every field the
 * backend reads from Stripe is pinned to its type here, so an SDK upgrade that
 * renames or retypes one fails `tsc` (the assertions below do not run). The
 * runtime test only keeps the file in the jest run.
 * Fields read today: webhook.ts, service.ts, refund.ts. Events named in the
 * brief (charge.refund.updated, refund.failed, charge.dispute.*) are pinned for
 * the branches that read them.
 */
import type Stripe from "stripe"

type Eq<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false
const yes = <_T extends true>() => undefined

type Session = Stripe.Checkout.Session
type Refund = Stripe.Refund
type Dispute = Stripe.Dispute

// checkout.session.* (webhook.ts, service.ts)
yes<Eq<Session["object"], "checkout.session">>()
yes<Eq<Session["id"], string>>()
yes<Eq<Session["livemode"], boolean>>()
// SDK 23 types enums as open unions (`'paid' | OtherString`): the literals we
// compare against must stay assignable to the field, and the field must be a string.
yes<"payment" extends Session["mode"] ? true : false>()
yes<"paid" extends Session["payment_status"] ? true : false>()
yes<"unpaid" extends Session["payment_status"] ? true : false>()
yes<"no_payment_required" extends Session["payment_status"] ? true : false>()
yes<"complete" extends NonNullable<Session["status"]> ? true : false>()
yes<"expired" extends NonNullable<Session["status"]> ? true : false>()
yes<"open" extends NonNullable<Session["status"]> ? true : false>()
yes<Eq<Session["mode"] extends string ? true : false, true>>()
yes<Eq<null extends Session["status"] ? true : false, true>>()
yes<Eq<Session["amount_total"], number | null>>()
yes<Eq<Session["currency"], string | null>>()
yes<Eq<Session["client_reference_id"], string | null>>()
yes<Eq<Session["metadata"], Stripe.Metadata | null>>()
yes<Eq<Session["url"], string | null>>()
yes<Eq<Session["expires_at"], number>>()
yes<Eq<Session["payment_intent"], string | Stripe.PaymentIntent | null>>()

// refund (refund.ts, charge.refund.updated, refund.failed)
yes<Eq<Refund["object"], "refund">>()
yes<Eq<Refund["id"], string>>()
yes<Eq<Refund["amount"], number>>()
yes<Eq<Refund["currency"], string>>()
yes<Eq<Refund["payment_intent"], string | Stripe.PaymentIntent | null>>()
yes<Eq<Refund["metadata"], Stripe.Metadata | null>>()
// Refund.status is `string | null` in SDK 23 (no enum): refund.ts validates it with zod.
yes<Eq<Refund["status"], string | null>>()
yes<Eq<Refund["failure_reason"] extends string | undefined ? true : false, true>>()

// disputes (charge.dispute.*)
yes<Eq<Dispute["object"], "dispute">>()
yes<Eq<Dispute["id"], string>>()
yes<Eq<Dispute["amount"], number>>()
yes<Eq<Dispute["currency"], string>>()
yes<Eq<Dispute["reason"], string>>()
yes<Eq<Dispute["charge"], string | Stripe.Charge>>()

// event names and payload types
type EventOf<T extends Stripe.Event["type"]> = Extract<Stripe.Event, { type: T }>
yes<Eq<EventOf<"checkout.session.completed">["data"]["object"], Session>>()
yes<Eq<EventOf<"checkout.session.async_payment_succeeded">["data"]["object"], Session>>()
yes<Eq<EventOf<"checkout.session.async_payment_failed">["data"]["object"], Session>>()
yes<Eq<EventOf<"checkout.session.expired">["data"]["object"], Session>>()
yes<Eq<EventOf<"charge.refund.updated">["data"]["object"], Refund>>()
yes<Eq<EventOf<"refund.failed">["data"]["object"], Refund>>()
yes<Eq<EventOf<"charge.dispute.created">["data"]["object"], Dispute>>()
yes<Eq<EventOf<"charge.dispute.updated">["data"]["object"], Dispute>>()
yes<Eq<EventOf<"charge.dispute.closed">["data"]["object"], Dispute>>()
yes<Eq<EventOf<"charge.dispute.funds_withdrawn">["data"]["object"], Dispute>>()
yes<Eq<EventOf<"charge.dispute.funds_reinstated">["data"]["object"], Dispute>>()
yes<Eq<Stripe.Event["livemode"], boolean>>()
yes<Eq<Stripe.Event["id"], string>>()

describe("stripe sdk contract (compile-time)", () => {
  it("is checked by tsc", () => {
    expect(true).toBe(true)
  })
})
