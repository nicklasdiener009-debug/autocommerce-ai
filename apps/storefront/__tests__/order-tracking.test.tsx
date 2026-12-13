// Order tracking UX (B139-05): status timeline, delivered detection, carrier
// link without personal data in its URL, in both languages.
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { OrderFulfilment } from "@/components/OrderFulfilment"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import type { OrderShipment } from "@/lib/medusa/types"
import {
  isDelivered,
  safeTrackingUrl,
  shipmentProgress,
} from "@/lib/order-tracking"

const REF = "AbCdEfGhIjKlMnOpQrStUv"
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")

const parcel = (over: Partial<OrderShipment> = {}): OrderShipment => ({
  carrier: "PostNL",
  tracking_number: "3S123",
  tracking_url: "https://tracking.example/3S123",
  status: "in_transit",
  estimated_delivery: null,
  delivered_at: null,
  ...over,
})

describe("shipmentProgress", () => {
  it.each([
    ["pending", 1, false, false],
    ["something_new", 1, false, false],
    ["in_transit", 2, false, false],
    ["out_for_delivery", 2, false, false],
    ["delivered", 3, true, false],
    ["exception", 2, false, true],
    ["lost", 2, false, true],
    ["returned_to_sender", 2, false, true],
  ])("%s -> step %i", (status, reached, delivered, problem) => {
    expect(shipmentProgress({ status, delivered_at: null })).toEqual({
      reached,
      delivered,
      problem,
    })
  })

  it("counts a delivery date as delivered even if the status lags", () => {
    const s = { status: "in_transit", delivered_at: "2026-12-12T10:00:00Z" }
    expect(isDelivered(s)).toBe(true)
    expect(shipmentProgress(s).delivered).toBe(true)
  })
})

describe("safeTrackingUrl", () => {
  it("keeps a plain https carrier link", () => {
    expect(safeTrackingUrl("https://jouw.postnl.nl/track/3S123?lang=nl")).toBe(
      "https://jouw.postnl.nl/track/3S123?lang=nl"
    )
  })

  it("drops query parameters that may carry personal data, and the fragment", () => {
    const out = safeTrackingUrl(
      "https://www.dhl.de/track?piececode=JJD1&zip=10115&postcode=1011AB&PLZ=10115&email=a%40b.example&name=Jan&phone=0612&lang=de#x"
    )
    expect(out).toBe("https://www.dhl.de/track?piececode=JJD1&lang=de")
  })

  it.each([
    [
      "nl",
      "achternaam=a&Voornaam=b&woonplaats=c&straat=d&huisnummer=1&straatnaam=e&%61chternaam=f",
    ],
    [
      "de",
      "Adresse=a&Stra%C3%9Fe=b&STRASSE=c&Ort=d&anschrift=e&Rufnummer=1&liefer%5Bort%5D=f&%6Frt=g",
    ],
  ])(
    "removes %s personal fields, including encoded and repeated keys, without losing tracking identifiers",
    (_, fields) => {
      const base = "https://www.dhl.de/track?transport=NL1&piececode=JJD1"
      expect(safeTrackingUrl(`${base}&${fields}&lang=de`)).toBe(
        `${base}&lang=de`
      )
    }
  )

  it("strips localized house, mobile and delivery fields with escaped mixed-case names", () => {
    const url =
      "https://www.dhl.de/track?transport=NL1&Hausnummer=1&Handynummer=a&Mobilnummer=b&LieferOrt=c&huisnr=2&mobielnummer=d&LiEfEr%4FrT=e&HuIs%4Er=3&piececode=JJD1"
    expect(safeTrackingUrl(url)).toBe(
      "https://www.dhl.de/track?transport=NL1&piececode=JJD1"
    )
  })

  it.each([
    null,
    "",
    "not a url",
    "http://tracking.example/3S123",
    "javascript:alert(1)",
    "https://user:pw@tracking.example/3S123",
  ])("refuses %s", (raw) => {
    expect(safeTrackingUrl(raw)).toBeNull()
  })
})

describe.each([
  ["nl", nl],
  ["de", de],
] as const)("order tracking on the order page (%s)", (locale, dict) => {
  const t = dict.orderStatus
  const render = (shipments: OrderShipment[]) =>
    renderToStaticMarkup(
      <OrderFulfilment
        locale={locale}
        dict={dict}
        orderRef={REF}
        shipments={shipments}
      />
    )

  it("shows a four-step timeline with the current step marked", () => {
    const html = render([parcel()])
    expect(html).toContain('data-testid="shipment-timeline"')
    expect(html).toContain('data-reached="in_transit"')
    expect(html).toContain('aria-current="step"')
    expect(html).toContain(`aria-label="${t.timelineLabel}"`)
    for (const step of Object.values(t.timelineSteps)) {
      expect(text(html)).toContain(step)
    }
    expect(text(html)).toContain(t.stepDone)
    expect(text(html)).toContain(t.stepCurrent)
    expect(html).not.toContain("delivered-notice")
  })

  it("says the parcel was delivered, with the date, and marks every step done", () => {
    const html = render([
      parcel({ status: "delivered", delivered_at: "2026-12-12T10:00:00Z" }),
    ])
    expect(html).toContain('data-testid="delivered-notice"')
    expect(text(html)).toContain(t.deliveredNotice)
    expect(text(html)).toContain(t.deliveredOn)
    expect(html).not.toContain('aria-current="step"')
    expect(html.match(/data-state="done"/g)).toHaveLength(4)
  })

  it("warns on a delivery problem instead of claiming progress", () => {
    const html = render([parcel({ status: "lost" })])
    expect(html).toContain('data-testid="delivery-problem"')
    expect(text(html)).toContain(t.deliveryProblem)
    expect(html).toContain('data-problem="true"')
    expect(html).not.toContain("delivered-notice")
  })

  it("links to the carrier without personal data and says it opens a new window", () => {
    const html = render([
      parcel({
        tracking_url: "https://tracking.example/t?code=3S123&postcode=1011AB",
      }),
    ])
    expect(html).toContain('href="https://tracking.example/t?code=3S123"')
    expect(html).not.toContain("1011AB")
    expect(html).toMatch(/referrerpolicy="no-referrer"/i)
    expect(text(html)).toContain(`${t.trackParcel} (PostNL)`)
    expect(text(html)).toContain(t.opensNewWindow)
  })

  it("shows no carrier link for an unsafe URL", () => {
    const html = render([parcel({ tracking_url: "http://tracking.example/x" })])
    expect(html).not.toContain('data-testid="track-parcel"')
    expect(text(html)).toContain("3S123")
  })
})
