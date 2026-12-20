// B183-07: order status link page states per locale (nl, de; the storefront
// has no EN dictionary yet), snapshot of the visible text, and a check that
// no page shows more than the order data the customer already has.
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/nl",
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/lib/actions", () => ({ forgetStaleCartAction: vi.fn() }))

import { OrderStatusSection } from "@/components/OrderStatusSection"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import type { OrderPageData } from "@/lib/order-page"
import { orderFixture } from "./fixtures"

const REF = "AbCdEfGhIjKlMnOpQrStUv"
const TOKEN = `l1.1800000000.${"A".repeat(43)}`
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()

const noActions = {
  can_cancel: false,
  can_return: false,
  cancellation_requested: false,
}
const shipment = (status: string) => ({
  carrier: "postnl",
  tracking_number: "3S123",
  tracking_url: "https://tracking.example/3S123",
  status,
  estimated_delivery: "2026-12-20T00:00:00.000Z",
  delivered_at: status === "delivered" ? "2026-12-19T10:00:00.000Z" : null,
})
const status = (
  view: string,
  extra: Record<string, unknown> = {}
): OrderPageData =>
  ({ kind: "status", view, ref: REF, ...extra }) as OrderPageData
const paid = (shipments: unknown[], actions = noActions) =>
  status("paid", { order: orderFixture, shipments, actions })

const SCENARIOS: Record<string, OrderPageData> = {
  pending: status("pending"),
  paid: paid([]),
  shipped: paid([shipment("in_transit")], { ...noActions, can_return: false }),
  delivered: paid([shipment("delivered")], { ...noActions, can_return: true }),
  returned: paid([shipment("returned_to_sender")]),
  refund_requested_cancellation: paid([], {
    ...noActions,
    cancellation_requested: true,
  }),
  cancelled: status("canceled"),
  failed: status("failed"),
  expired: status("expired"),
  needs_attention: status("needs_attention"),
  // Wrong, expired or missing token: the backend answers no access.
  wrong_or_expired_token: status("no_access"),
  invalid_ref: { kind: "status", view: "no_access", ref: null },
  unavailable: { kind: "unavailable" },
}

describe.each([
  ["nl", nl],
  ["de", de],
] as const)("order status link states (%s)", (locale, dict) => {
  const render = (d: OrderPageData) =>
    renderToStaticMarkup(
      <OrderStatusSection
        locale={locale}
        dict={dict}
        data={d}
        showOrderLink={false}
      />
    )

  it.each(Object.keys(SCENARIOS))("%s: visible text snapshot", (name) => {
    expect(text(render(SCENARIOS[name]))).toMatchSnapshot()
  })

  it.each(Object.keys(SCENARIOS))(
    "%s: no token and no PII beyond order data",
    (name) => {
      const html = render(SCENARIOS[name])
      expect(html).not.toContain(TOKEN)
      expect(html).not.toContain("l1.")
      // Only the masked address of the fixture may appear, never a raw one.
      expect(html).not.toMatch(/[\w.+-]+@(?!example\.com)[\w.-]+/)
      expect(html).not.toContain("street")
      // Nothing is shown for states without access.
      if (/no_access|unavailable|failed|expired|canceled/.test(name + "")) {
        expect(html).not.toContain("order-confirmation")
        expect(html).not.toContain(orderFixture.shipping_address.city)
      }
    }
  )

  it("the no-access page is the same for a wrong token and an unknown order", () => {
    expect(render(SCENARIOS.wrong_or_expired_token)).toBe(
      render(status("no_access", { ref: "ZyXwVuTsRqPoNmLkJiHgFe" })).replace(
        "ZyXwVuTsRqPoNmLkJiHgFe",
        REF
      )
    )
  })
})
