import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/self-service-actions", () => ({
  cancelRequestAction: vi.fn(),
  returnRequestAction: vi.fn(),
  orderLinesAction: vi.fn(),
  privacyRequestAction: vi.fn(),
  withdrawalRequestAction: vi.fn(),
  newsletterSignupAction: vi.fn(),
}))

import { NewsletterFormView } from "@/components/NewsletterForm"
import { SelfServiceFormView } from "@/components/SelfServiceForm"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import { emptyServiceState, type ServiceState } from "@/lib/self-service"

const noop = () => {}
const render = (
  kind: "cancel" | "return" | "privacy" | "withdraw",
  state: ServiceState,
  orderRef: string | null = null,
  locale: "nl" | "de" = "nl"
) =>
  renderToStaticMarkup(
    <SelfServiceFormView
      kind={kind}
      locale={locale}
      text={(locale === "nl" ? nl : de).service}
      orderRef={orderRef}
      state={state}
      pending={false}
      action={noop}
    />
  )

describe("self-service form", () => {
  it("labels every input and links hints", () => {
    const html = render("cancel", emptyServiceState)
    for (const id of ["svc-display_id", "svc-email", "svc-reason"])
      expect(html).toContain(`for="${id}"`)
    expect(html).toContain('aria-describedby="svc-display_id-hint"')
  })
  it("links errors to fields and gives a focusable summary", () => {
    const html = render("return", {
      outcome: null,
      values: { display_id: "x" },
      fieldErrors: { display_id: "invalid_order_number", email: "required" },
    })
    expect(html).toContain('id="svc-display_id-error"')
    expect(html).toContain("svc-display_id-error")
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('tabindex="-1"')
    expect(html).toContain('href="#svc-email"')
  })
  it("shows the received outcome as a status, errors as alerts", () => {
    expect(
      render("privacy", { ...emptyServiceState, outcome: "received" })
    ).toContain('role="status"')
    const nf = render("cancel", { ...emptyServiceState, outcome: "not_found" })
    expect(nf).toContain('role="alert"')
    expect(nf).toContain(nl.service.outcomes.notFound)
  })
  it("puts only the order reference, never a token or e-mail, in the page", () => {
    const html = render("cancel", emptyServiceState, "ord_ref_1234567890abcdef")
    expect(html).toContain('name="order_ref"')
    expect(html).not.toMatch(/token/i)
  })
  it("renders the privacy kind choice in German", () => {
    const html = render("privacy", emptyServiceState, null, "de")
    expect(html).toContain(de.service.kindDeletion)
    expect(html).toContain("<legend>")
  })
})

describe("newsletter form", () => {
  it("announces the outcome politely", () => {
    const html = renderToStaticMarkup(
      <NewsletterFormView
        locale="nl"
        text={nl.newsletterSignup}
        state={{ outcome: "received" }}
        pending={false}
        action={noop}
      />
    )
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain(nl.newsletterSignup.received)
  })
})

describe("return picker render (AG-016-06)", () => {
  const lines = {
    outcome: null,
    lines: [
      { order_line_id: "ordli_1", quantity: 2, returnable_quantity: 2 },
      { order_line_id: "ordli_2", quantity: 1, returnable_quantity: 0 },
    ],
  }
  for (const locale of ["nl", "de"] as const) {
    it(`labels each quantity field and caps it (${locale})`, () => {
      const html = renderToStaticMarkup(
        <SelfServiceFormView
          kind="return"
          locale={locale}
          text={(locale === "nl" ? nl : de).service}
          orderRef={null}
          state={emptyServiceState}
          pending={false}
          action={noop}
          linesState={lines}
          loadLines={noop}
        />
      )
      expect(html).toContain('for="svc-qty-1"')
      expect(html).toContain('for="svc-qty-2"')
      expect(html).toContain('name="qty_ordli_1"')
      expect(html).toContain('max="2"')
      expect(html).toContain('name="lines_loaded"')
      // A line with nothing left cannot be picked.
      expect(html).toMatch(/id="svc-qty-2"[^>]*disabled/)
      expect(html).toContain("<legend>")
    })
  }
  it("shows no picker for cancel, or before the items were loaded", () => {
    expect(render("cancel", emptyServiceState)).not.toContain("svc-qty-")
    expect(render("return", emptyServiceState)).not.toContain("svc-qty-")
    expect(render("return", emptyServiceState)).not.toContain(
      "service-load-lines"
    )
  })
})

describe("withdrawal form (B162-04a)", () => {
  it("asks name, order and e-mail, no reason, and submits with Widerruf bestätigen", () => {
    const html = render("withdraw", emptyServiceState, null, "de")
    for (const id of ["svc-name", "svc-display_id", "svc-email"])
      expect(html).toContain(`for="${id}"`)
    expect(html).not.toContain("svc-reason")
    expect(html).toContain("Widerruf bestätigen")
  })
  it("shows the receipt outcome", () => {
    const html = render(
      "withdraw",
      { ...emptyServiceState, outcome: "received" },
      null,
      "nl"
    )
    expect(html).toContain("ontvangstbevestiging met datum en tijd")
  })
})
