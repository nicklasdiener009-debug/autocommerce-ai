import {
  customerActions,
  customerOrderState,
  customerRefundState,
  customerReturnState,
  presentShipments,
} from "../view"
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

describe("coarse customer states (B118-01)", () => {
  it("order state", () => {
    expect(customerOrderState("cancelled")).toBe("cancelled")
    expect(customerOrderState("cancellation_requested")).toBe(
      "cancellation_requested"
    )
    expect(customerOrderState("manual_intervention")).toBe("active")
    expect(customerOrderState(null)).toBe("active")
  })
  it("return state: newest non-cancelled return decides", () => {
    expect(customerReturnState([])).toBeNull()
    expect(customerReturnState([{ status: "cancelled" }])).toBeNull()
    expect(customerReturnState([{ status: "in_transit" }])).toBe("accepted")
    expect(customerReturnState([{ status: "rejected" }])).toBe("rejected")
    expect(customerReturnState([{ status: "closed" }])).toBe("completed")
  })
  it("refund state: succeeded wins, failed reads pending", () => {
    expect(customerRefundState([])).toBeNull()
    expect(customerRefundState([{ status: "cancelled" }])).toBeNull()
    expect(customerRefundState([{ status: "submitted" }])).toBe("pending")
    expect(
      customerRefundState([{ status: "failed" }, { status: "succeeded" }])
    ).toBe("refunded")
  })
})
