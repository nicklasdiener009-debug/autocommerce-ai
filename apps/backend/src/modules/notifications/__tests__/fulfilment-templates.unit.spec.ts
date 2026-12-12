import { render } from "../templates"
import {
  FULFILMENT_TEMPLATES,
  fulfilmentLocale,
  renderFulfilment,
  type FulfilmentEmailData,
} from "../templates/fulfilment"

const opts = {
  envLabel: "TEST",
  supportContact: "[support contact placeholder]",
}

const data = (
  over: Partial<FulfilmentEmailData> = {}
): FulfilmentEmailData => ({
  locale: "nl-NL",
  display_id: 42,
  parcels: [
    {
      carrier_code: "postnl",
      tracking_number: "3SABC1234567",
      tracking_url: "https://jouw.postnl.nl/track/3SABC1234567",
      estimated_delivery: "2026-12-14T00:00:00.000Z",
    },
  ],
  ...over,
})

describe("fulfilment templates (AG-009-04)", () => {
  it("renders every kind in every locale with the order number, test label and support line", () => {
    for (const template of Object.values(FULFILMENT_TEMPLATES))
      for (const locale of ["nl-NL", "de-DE", "en"] as const) {
        const r = renderFulfilment(template, data({ locale }) as any, opts)!
        expect(r.subject).toMatch(/^\[TEST\] .*#42/)
        expect(r.text).toContain("#42")
        expect(r.text).toContain("3SABC1234567")
        expect(r.text).toContain("https://jouw.postnl.nl/track/3SABC1234567")
        expect(r.text).toContain("2026-12-14")
        expect(r.text).toContain(opts.supportContact)
        expect(r.html).toContain(`lang="${locale.slice(0, 2)}"`)
        expect(r.html).toContain(
          'href="https://jouw.postnl.nl/track/3SABC1234567"'
        )
      }
  })

  it("has distinct wording per kind and locale", () => {
    const subjects = new Set<string>()
    for (const template of Object.values(FULFILMENT_TEMPLATES))
      for (const locale of ["nl-NL", "de-DE", "en"] as const)
        subjects.add(
          renderFulfilment(template, data({ locale }) as any, opts)!.subject
        )
    expect(subjects.size).toBe(12)
    expect(
      renderFulfilment(
        FULFILMENT_TEMPLATES.delayed,
        data({ locale: "de-DE" }) as any,
        opts
      )!.subject
    ).toContain("Verzögerung")
  })

  it("is reached through render() and leaves unknown templates to it", () => {
    expect(
      render(FULFILMENT_TEMPLATES.shipped, data() as any, opts).subject
    ).toContain("verzonden")
    expect(renderFulfilment("order-confirmation", {}, opts)).toBeNull()
    expect(() => render("nope", {}, opts)).toThrow("ac-mail:unknown_template")
  })

  it("escapes values, drops non-https links, strips header line breaks and handles missing data", () => {
    const r = renderFulfilment(
      FULFILMENT_TEMPLATES.shipped,
      {
        locale: "xx",
        display_id: "7\r\nBcc: x",
        parcels: [
          {
            carrier_code: "<b>dhl</b>",
            tracking_number: null,
            tracking_url: "http://evil.example/track",
            estimated_delivery: null,
          },
          {
            carrier_code: null,
            tracking_number: null,
            tracking_url: "javascript:alert(1)",
            estimated_delivery: null,
          },
        ],
      },
      { envLabel: "\n", supportContact: "x" }
    )!
    expect(r.subject).toBe("[TEST] Your order #7 Bcc: x has shipped")
    expect(r.html).toContain("&lt;b&gt;dhl&lt;/b&gt;")
    expect(r.html).not.toContain("evil.example")
    expect(r.text).not.toContain("evil.example")
    expect(r.html).not.toContain("javascript:")
    const empty = renderFulfilment(
      FULFILMENT_TEMPLATES.delivered,
      { locale: "en" },
      opts
    )!
    expect(empty.subject).toBe("[TEST] Your order # has been delivered")
    expect(empty.html).not.toContain("<a ")
  })

  it("picks the locale from the order locale, then the destination country, else English", () => {
    expect(fulfilmentLocale("de-AT", "nl")).toBe("de-DE")
    expect(fulfilmentLocale("NL", null)).toBe("nl-NL")
    expect(fulfilmentLocale("en-GB", "de")).toBe("en")
    expect(fulfilmentLocale(null, "at")).toBe("de-DE")
    expect(fulfilmentLocale(undefined, "DE")).toBe("de-DE")
    expect(fulfilmentLocale("fr", "be")).toBe("nl-NL")
    expect(fulfilmentLocale("fr", "nl")).toBe("nl-NL")
    expect(fulfilmentLocale(42, 7)).toBe("en")
  })
})

describe("fulfilment templates label fallback", () => {
  it("uses TEST when the environment label is empty", () => {
    const r = renderFulfilment(
      Object.values(FULFILMENT_TEMPLATES)[0],
      data() as any,
      { ...opts, envLabel: "" }
    )!
    expect(r.subject.startsWith("[TEST] ")).toBe(true)
  })
})
