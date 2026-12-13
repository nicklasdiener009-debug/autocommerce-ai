import { customerActions, presentShipments } from "../view"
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

describe("native Medusa fulfilments on the status page (B150-05)", () => {
  const { presentNativeFulfilments } = require("../view")
  const shipped = "2026-12-10T10:00:00.000Z"

  it("shows a shipped fulfilment with its tracking number and an allow-listed URL", () => {
    const out = presentNativeFulfilments([
      {
        id: "ful_1",
        shipped_at: shipped,
        labels: [
          {
            tracking_number: "3SABCD1234567",
            tracking_url:
              "https://jouw.postnl.nl/track-and-trace/3SABCD1234567",
          },
        ],
      },
    ])
    expect(out).toEqual([
      {
        carrier: null,
        tracking_number: "3SABCD1234567",
        tracking_url: "https://jouw.postnl.nl/track-and-trace/3SABCD1234567",
        status: "in_transit",
        estimated_delivery: null,
        delivered_at: null,
      },
    ])
  })

  it("status: delivered wins over shipped; a tracking number alone is pending", () => {
    const out = presentNativeFulfilments([
      {
        id: "a",
        shipped_at: shipped,
        delivered_at: "2026-12-12T09:00:00Z",
        labels: [],
      },
      { id: "b", labels: [{ tracking_number: "T-1" }] },
    ])
    expect(out.map((s: any) => s.status)).toEqual(["delivered", "pending"])
    expect(out[0].delivered_at).toBe("2026-12-12T09:00:00.000Z")
    expect(out[0].tracking_number).toBeNull()
  })

  it("hides cancelled and not-yet-shipped fulfilments without tracking", () => {
    expect(
      presentNativeFulfilments([
        { id: "a", shipped_at: shipped, canceled_at: "2026-12-11T00:00:00Z" },
        { id: "b", labels: [] },
        { id: "c", labels: null },
      ])
    ).toEqual([])
  })

  it("drops a tracking URL that is not on the carrier allow-list (look-alike, http, credentials, unknown host)", () => {
    for (const url of [
      "https://jouw.postnl.nl.evil.example/x",
      "http://jouw.postnl.nl/x",
      "https://user:pw@jouw.postnl.nl/x",
      "https://track.example.com/x",
      "javascript:alert(1)",
      "https://jouw.postnl.nl:8443/x",
    ]) {
      const [s] = presentNativeFulfilments([
        {
          shipped_at: shipped,
          labels: [{ tracking_number: "N1", tracking_url: url }],
        },
      ])
      expect(s.tracking_url).toBeNull()
      expect(s.tracking_number).toBe("N1")
    }
  })

  it("refuses a tracking number that does not look like one", () => {
    const [s] = presentNativeFulfilments([
      {
        shipped_at: shipped,
        labels: [{ tracking_number: "<script>x</script>" }],
      },
    ])
    expect(s.tracking_number).toBeNull()
  })

  it("does not repeat a number already shown from a supplier shipment, and dedupes itself", () => {
    const out = presentNativeFulfilments(
      [
        { shipped_at: shipped, labels: [{ tracking_number: "SUP1" }] },
        { shipped_at: shipped, labels: [{ tracking_number: "NAT1" }] },
        { shipped_at: shipped, labels: [{ tracking_number: "NAT1" }] },
      ],
      [{ tracking_number: "SUP1" }]
    )
    expect(out.map((s: any) => s.tracking_number)).toEqual(["NAT1"])
  })

  it("a delivered native fulfilment lets the customer start a return", () => {
    const shipments = presentNativeFulfilments([
      { shipped_at: shipped, delivered_at: "2026-12-12T09:00:00Z" },
    ])
    expect(customerActions("in_fulfilment", shipments)).toMatchObject({
      can_cancel: false,
      can_return: true,
    })
  })
})
