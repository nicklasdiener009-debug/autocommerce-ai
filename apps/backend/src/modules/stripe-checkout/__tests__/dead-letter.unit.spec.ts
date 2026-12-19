import Stripe from "stripe"
import {
  isReplayableType,
  planReplay,
  relatedRef,
  signReplayBody,
} from "../dead-letter"
import { verifyStripeEvent, WORKER_TOLERANCE_SECONDS } from "../signature"

const SECRET = "whsec_" + "test" + "secret"

describe("dead letter rules", () => {
  it("replaying a processed event is a no-op", () => {
    expect(
      planReplay(
        { event_type: "checkout.session.completed", status: "replayed" },
        false
      )
    ).toEqual({ action: "noop", code: "already_replayed" })
  })

  it("a pending capture replays", () => {
    expect(
      planReplay(
        { event_type: "checkout.session.completed", status: "pending" },
        false
      )
    ).toEqual({ action: "replay" })
  })

  it("refund or dispute before the capture is refused, after it is allowed", () => {
    for (const t of ["charge.dispute.created", "charge.refund.updated"]) {
      expect(planReplay({ event_type: t, status: "pending" }, true)).toEqual({
        action: "refuse",
        code: "out_of_order",
      })
    }
    expect(
      planReplay(
        { event_type: "charge.dispute.created", status: "pending" },
        false
      )
    ).toEqual({ action: "replay" })
  })

  it("unknown types are not replayable", () => {
    expect(isReplayableType("customer.created")).toBe(false)
    expect(
      planReplay({ event_type: "customer.created", status: "pending" }, false)
    ).toEqual({
      action: "refuse",
      code: "not_replayable",
    })
  })

  it("related ref comes from the session metadata or the dispute payment intent", () => {
    expect(
      relatedRef({
        type: "checkout.session.completed",
        data: { object: { metadata: { session_id: "payses_1" } } },
      } as any)
    ).toBe("payses_1")
    expect(
      relatedRef({
        type: "charge.dispute.created",
        data: { object: { payment_intent: "pi_1" } },
      } as any)
    ).toBe("pi_1")
  })
})

describe("replay signing", () => {
  const body = JSON.stringify({
    id: "evt_1",
    type: "checkout.session.completed",
    object: "event",
  })

  it("a re-signed stored body passes the unchanged worker verification", () => {
    const header = signReplayBody(body, SECRET)
    const ev = verifyStripeEvent(body, header, SECRET, WORKER_TOLERANCE_SECONDS)
    expect(ev.id).toBe("evt_1")
  })

  it("a tampered body or the wrong secret never verifies (invalid signature is never valid)", () => {
    const header = signReplayBody(body, SECRET)
    expect(() => verifyStripeEvent(body + " ", header, SECRET)).toThrow()
    expect(() => verifyStripeEvent(body, header, "whsec_" + "other")).toThrow()
  })

  it("refuses to sign without a secret", () => {
    expect(() => signReplayBody(body, undefined)).toThrow()
  })

  it("the ingress still rejects a bad signature", () => {
    expect(() => verifyStripeEvent(body, "t=1,v1=abc", SECRET)).toThrow()
    expect(Stripe.webhooks).toBeDefined()
  })
})
