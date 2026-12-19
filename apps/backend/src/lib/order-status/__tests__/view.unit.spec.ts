import { customerActions, presentReturns, presentShipments } from "../view"
import {
  isLinkToken,
  orderStatusUrl,
  signOrderLink,
  verifyOrderLink,
} from "../../order-link"

const ENV = { ORDER_LINK_SECRET: "s".repeat(40) } as NodeJS.ProcessEnv
const REF = "AbCdEfGhIjKlMnOpQrStUv"
const NOW = 1_800_000_000

describe("signed order link (AG-016-05)", () => {
  it("verifies for its own reference until it expires", () => {
    const t = signOrderLink(REF, NOW, ENV)!
    expect(isLinkToken(t)).toBe(true)
    expect(verifyOrderLink(REF, t, NOW + 10, ENV)).toBe(true)
    expect(verifyOrderLink(REF, t, NOW + 91 * 86400, ENV)).toBe(false)
  })

  it("refuses another reference, a tampered token and another secret", () => {
    const t = signOrderLink(REF, NOW, ENV)!
    expect(verifyOrderLink("ZyXwVuTsRqPoNmLkJiHgFe", t, NOW, ENV)).toBe(false)
    expect(verifyOrderLink(REF, t.slice(0, -2) + "xx", NOW, ENV)).toBe(false)
    const [p, exp, sig] = t.split(".")
    expect(
      verifyOrderLink(REF, `${p}.${Number(exp) + 999}.${sig}`, NOW, ENV)
    ).toBe(false)
    expect(
      verifyOrderLink(REF, t, NOW, { ORDER_LINK_SECRET: "t".repeat(40) })
    ).toBe(false)
    expect(verifyOrderLink(REF, "l1.1.x", NOW, ENV)).toBe(false)
    expect(verifyOrderLink(REF, undefined, NOW, ENV)).toBe(false)
  })

  it("fails closed without a long enough secret", () => {
    expect(signOrderLink(REF, NOW, {} as NodeJS.ProcessEnv)).toBeNull()
    expect(
      signOrderLink(REF, NOW, { ORDER_LINK_SECRET: "short" } as never)
    ).toBeNull()
    const t = signOrderLink(REF, NOW, ENV)!
    expect(verifyOrderLink(REF, t, NOW, {} as NodeJS.ProcessEnv)).toBe(false)
    expect(signOrderLink("bad ref", NOW, ENV)).toBeNull()
  })

  it("builds the storefront link with the token only in the query", () => {
    const t = signOrderLink(REF, NOW, ENV)!
    const u = new URL(orderStatusUrl("https://shop.example", "nl-NL", REF, t))
    expect(u.pathname).toBe(`/nl/order/${REF}/link`)
    expect(u.searchParams.get("k")).toBe(t)
  })
})

describe("customer view of an order", () => {
  it("keeps only https tracking links and normalises dates", () => {
    const [a, b] = presentShipments([
      {
        carrier_code: "postnl",
        tracking_number: "3S1",
        tracking_url: "https://t.example/3S1",
        status: "in_transit",
        estimated_delivery: new Date("2026-12-20T00:00:00Z"),
      },
      { tracking_url: "javascript:alert(1)" },
    ])
    expect(a).toMatchObject({
      carrier: "postnl",
      tracking_url: "https://t.example/3S1",
      estimated_delivery: "2026-12-20T00:00:00.000Z",
    })
    expect(b).toMatchObject({ tracking_url: null, status: "pending" })
  })

  it.each([
    [null, [], true, false],
    ["in_fulfilment", [], true, false],
    ["cancellation_requested", [], false, false],
    ["fulfilled", [], false, true],
    ["cancelled", [], false, false],
    ["in_fulfilment", [{ status: "delivered" }], false, true],
    ["manual_intervention", [], false, false],
  ])("ops %s with %j: cancel %s, return %s", (ops, ships, cancel, ret) => {
    const a = customerActions(ops as string | null, ships)
    expect([a.can_cancel, a.can_return]).toEqual([cancel, ret])
  })

  it("flags an open cancellation request", () => {
    expect(
      customerActions("cancellation_requested", []).cancellation_requested
    ).toBe(true)
  })
})

describe("presentReturns (B168-03)", () => {
  it("maps every internal return status to a customer step", () => {
    const expected: Record<string, string> = {
      requested: "in_review",
      under_review: "in_review",
      escalated: "in_review",
      authorised: "approved",
      in_transit: "on_the_way",
      received: "received",
      closed: "completed",
      rejected: "rejected",
      cancelled: "cancelled",
    }
    for (const [status, step] of Object.entries(expected)) {
      expect(presentReturns([{ status }])[0].step).toBe(step)
    }
  })

  it("shows an unknown status as in review, never as an outcome", () => {
    expect(presentReturns([{ status: "weird" }])[0].step).toBe("in_review")
    expect(presentReturns([{}])[0].step).toBe("in_review")
  })

  it("exposes only the step and dates, no ids or internal fields, oldest first", () => {
    const out = presentReturns([
      {
        status: "closed",
        created_at: new Date("2026-12-10T10:00:00Z"),
        closed_at: "2026-12-15T10:00:00Z",
        ...({ id: "ret_1", approval_id: "apr_1", reason_code: "x" } as object),
      },
      { status: "requested", created_at: "2026-12-01T10:00:00Z" },
    ])
    expect(out.map((r) => r.step)).toEqual(["in_review", "completed"])
    expect(Object.keys(out[1]).sort()).toEqual([
      "closed_at",
      "received_at",
      "refund",
      "requested_at",
      "step",
    ])
    expect(JSON.stringify(out)).not.toMatch(/ret_1|apr_1/)
  })

  it("reads the refund as none, processing or refunded, never an amount", () => {
    const refunds = new Map([
      ["r_ok", "succeeded"],
      ["r_wait", "submitted"],
      ["r_gone", "cancelled"],
    ])
    const rows = [
      { status: "received", refund_request_id: "r_ok" },
      { status: "received", refund_request_id: "r_wait" },
      { status: "received", refund_request_id: "r_gone" },
      { status: "received", refund_request_id: "r_unknown" },
      { status: "received" },
    ]
    expect(presentReturns(rows, refunds).map((r) => r.refund)).toEqual([
      "refunded",
      "processing",
      "none",
      "none",
      "none",
    ])
  })
})

describe("customerActions with returnable units (B169-08)", () => {
  it("hides the return button when every unit is in an open return", () => {
    expect(customerActions("fulfilled", [], 0).can_return).toBe(false)
    expect(customerActions("fulfilled", [], 1).can_return).toBe(true)
    expect(customerActions("fulfilled", [], null).can_return).toBe(true)
    expect(customerActions("in_fulfilment", [], 3).can_return).toBe(false)
  })
})
