// B131-06: failure pages are localised, show no exception details or
// internal ids, and keep a way out (retry, home).
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

let locale = "nl"
vi.mock("next/navigation", () => ({
  useParams: () => ({ locale }),
}))
vi.mock("next/root-params", () => ({ locale: async () => locale }))

import ErrorPage from "@/app/[locale]/error"
import NotFound from "@/app/[locale]/not-found"
import GlobalNotFound from "@/app/global-not-found"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"

const boom = Object.assign(
  new Error("ECONNREFUSED 10.0.0.5:5432 cart_01ABCDEF sk_test_secret"),
  {
    stack: "Error: x\n    at /app/apps/storefront/lib/cart.ts:12:3",
    digest: "d1",
  }
)
const LEAK =
  /ECONNREFUSED|10\.0\.0|cart_01|sk_test|\/app\/|\.ts:\d|stack|digest|undefined/i

describe("error page", () => {
  it.each([
    ["nl", nl],
    ["de", de],
  ] as const)(
    "%s: localised, alert role, retry and home, no details",
    (l, dict) => {
      locale = l
      const html = renderToStaticMarkup(
        <ErrorPage error={boom} retry={() => {}} />
      )
      expect(html).toContain('role="alert"')
      expect(html).toContain(dict.error.title)
      expect(html).toContain(dict.error.retry)
      expect(html).toContain(`href="/${l}"`)
      expect(html).not.toMatch(LEAK)
    }
  )

  it("falls back to the default locale for an unknown locale param", () => {
    locale = "xx"
    const html = renderToStaticMarkup(
      <ErrorPage error={boom} retry={() => {}} />
    )
    expect(html).toContain(nl.error.title)
  })
})

describe("not found pages", () => {
  it.each([
    ["nl", nl],
    ["de", de],
  ] as const)("%s: localised with a way home", async (l, dict) => {
    locale = l
    const html = renderToStaticMarkup(await NotFound())
    expect(html).toContain(dict.notFound.title)
    expect(html).toContain(`href="/${l}"`)
    expect(html).not.toMatch(LEAK)
  })

  it("global 404 shows both languages and links to both markets", () => {
    const html = renderToStaticMarkup(<GlobalNotFound />)
    for (const dict of [nl, de]) expect(html).toContain(dict.notFound.title)
    expect(html).toContain('href="/nl')
    expect(html).toContain('href="/de')
    expect(html).not.toMatch(LEAK)
  })
})
