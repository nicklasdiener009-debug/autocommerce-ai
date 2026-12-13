// B142-05: legal pages nl/de complete and free of placeholder text, the
// footer links every legal page incl. the withdrawal form and contact, and
// unknown locales, products and legal pages answer a friendly 404.
import { existsSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const rootLocale = vi.hoisted(() => ({ value: "nl" as string | undefined }))
vi.mock("next/root-params", () => ({ locale: async () => rootLocale.value }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/nl",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND")
  },
}))
vi.mock("@/lib/actions", () => ({}))
vi.mock("@/lib/self-service-actions", () => ({
  newsletterSignupAction: vi.fn(),
}))
const gate = vi.hoisted(() => ({ result: "ok" as string }))
vi.mock("@/lib/product-gate", () => ({
  productGate: async () => gate.result,
}))

import GlobalNotFound from "@/app/global-not-found"
import LocaleNotFound from "@/app/[locale]/not-found"
import { SiteFooter } from "@/components/Shell"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import { isLegalPage, legalDoc, legalPages, legalTitle } from "@/lib/legal"
import { PLACEHOLDER, readSeller } from "@/lib/legal-content/seller"
import { proxy } from "@/proxy"

const dicts = { nl, de } as const
const seller = readSeller({
  LEGAL_SELLER_NAME: "Test BV",
  LEGAL_SELLER_ADDRESS: "Teststraat 1, 1234 AB Teststad",
  LEGAL_SELLER_EMAIL: "info@example.invalid",
  LEGAL_SELLER_PHONE: "+31 20 000 0000",
  LEGAL_SELLER_KVK: "00000000",
  LEGAL_SELLER_REGISTER: "Handelsregister Teststad",
  LEGAL_SELLER_VAT_ID: "NL000000000B01",
  LEGAL_SELLER_REPRESENTATIVE: "T. Tester",
  LEGAL_DELIVERY_DAYS: "2-4",
})
const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/g, " ")
    .replace(/\s+/g, " ")
const PLACEHOLDER_TEXT =
  /\bTODO\b|\bFIXME\b|\bTBD\b|\bXXX\b|lorem|ipsum|\{\{|\}\}|\$\{|\bundefined\b|\bnull\b|\bNaN\b|\[object /i

describe("legal pages nl/de (B142-05 a)", () => {
  it("terms, privacy, withdrawal and imprint exist in both languages", () => {
    for (const page of ["terms", "privacy", "withdrawal", "imprint"]) {
      expect(isLegalPage(page), page).toBe(true)
    }
  })

  for (const locale of ["nl", "de"] as const) {
    for (const page of legalPages) {
      it(`${locale}/${page}: titled, non-empty and without placeholder text`, () => {
        const doc = legalDoc(locale, page, seller)
        const title = legalTitle(dicts[locale], page)
        expect(title.trim().length).toBeGreaterThan(2)
        expect(PLACEHOLDER_TEXT.test(title)).toBe(false)
        expect(doc.sections.length).toBeGreaterThan(0)
        for (const s of doc.sections) {
          const parts = [s.heading, ...s.paragraphs, ...(s.items ?? [])]
          expect(s.heading.trim(), `${locale}/${page} heading`).not.toBe("")
          for (const p of parts) {
            expect(p.trim(), `${locale}/${page} empty text`).not.toBe("")
            expect(
              PLACEHOLDER_TEXT.exec(p)?.[0] ?? null,
              `${locale}/${page}: ${p.slice(0, 80)}`
            ).toBeNull()
            expect(p).not.toContain(PLACEHOLDER)
          }
        }
      })
    }

    it(`${locale}: the imprint names the configured seller and contact`, () => {
      const all = legalDoc(locale, "imprint", seller)
        .sections.flatMap((s) => [...s.paragraphs, ...(s.items ?? [])])
        .join("\n")
      expect(all).toContain("Test BV")
      expect(all).toContain("info@example.invalid")
      expect(all).toContain("Teststraat 1")
    })

    it(`${locale}: the dictionary's footer and 404 texts have no placeholder text`, () => {
      const d = dicts[locale]
      for (const v of [
        ...Object.values(d.footer),
        ...Object.values(d.notFound),
        ...Object.values(d.legal),
      ]) {
        if (typeof v !== "string") continue
        expect(PLACEHOLDER_TEXT.exec(v)?.[0] ?? null, v).toBeNull()
      }
    })
  }
})

describe("footer links (B142-05 b)", () => {
  const appDir = new URL("../app/", import.meta.url)
  for (const locale of ["nl", "de"] as const) {
    it(`${locale}: links every legal page, the withdrawal form, service and contact; all routes exist`, () => {
      const html = renderToStaticMarkup(
        <SiteFooter dict={dicts[locale]} locale={locale} />
      )
      const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
      for (const page of legalPages) {
        expect(hrefs, page).toContain(`/${locale}/legal/${page}`)
      }
      expect(hrefs).toContain(`/${locale}/legal/withdrawal-form`)
      for (const s of ["cancel", "return", "privacy"]) {
        expect(hrefs).toContain(`/${locale}/service/${s}`)
      }
      const text = textOf(html)
      expect(text).toContain(dicts[locale].footer.contactLink)
      expect(text).toContain(dicts[locale].legal.withdrawalFormLink)
      // contact points at the imprint, which holds the seller's address and e-mail
      expect(html).toMatch(
        new RegExp(
          `href="/${locale}/legal/imprint"[^>]*>${dicts[locale].footer.contactLink}<`
        )
      )
      // every in-store link is same-locale and resolves to an app route
      for (const href of hrefs) {
        expect(href.startsWith(`/${locale}/`), href).toBe(true)
        const [, , section, slug] = href.split("/")
        if (section === "legal") expect(isLegalPage(slug), href).toBe(true)
        else
          expect(
            existsSync(new URL(`[locale]/${section}/${slug}/page.tsx`, appDir)),
            href
          ).toBe(true)
      }
      // no visible label is empty or a placeholder
      for (const m of html.matchAll(/<a [^>]*>([^<]*)<\/a>/g)) {
        expect(m[1].trim()).not.toBe("")
        expect(PLACEHOLDER_TEXT.test(m[1])).toBe(false)
      }
    })
  }
})

describe("friendly 404s (B142-05 c)", () => {
  beforeEach(() => {
    gate.result = "ok"
  })

  it("an unknown locale prefix gets the bilingual global page with links home and no data", () => {
    const html = renderToStaticMarkup(<GlobalNotFound />)
    for (const d of [nl, de]) {
      expect(textOf(html)).toContain(d.notFound.title)
      expect(textOf(html)).toContain(d.notFound.text)
      expect(textOf(html)).toContain(d.notFound.backHome)
    }
    expect(html).toContain('href="/nl"')
    expect(html).toContain('href="/de"')
    expect(html).toContain('data-testid="not-found"')
  })

  it("the locale layout refuses an unknown locale with notFound()", async () => {
    const { default: Layout } = await import("@/app/[locale]/layout")
    await expect(
      Layout({
        children: null,
        params: Promise.resolve({ locale: "fr" }),
      } as never)
    ).rejects.toThrow("NEXT_NOT_FOUND")
  })

  for (const [value, expected] of [
    ["nl", nl],
    ["de", de],
    ["xx", nl],
    [undefined, nl],
  ] as const) {
    it(`in-store 404 for locale ${String(value)} is friendly and links home`, async () => {
      rootLocale.value = value
      const html = renderToStaticMarkup(await LocaleNotFound())
      const loc = value === "de" ? "de" : "nl"
      expect(textOf(html)).toContain(expected.notFound.title)
      expect(textOf(html)).toContain(expected.notFound.text)
      expect(html).toContain(`href="/${loc}"`)
    })
  }

  it("an unknown or unpublished product handle is rewritten to the 404 page with status 404", async () => {
    const { NextRequest } = await import("next/server")
    gate.result = "not_found"
    const res = await proxy(
      new NextRequest("https://shop.example.test/de/products/no-such-thing")
    )
    expect(res.status).toBe(404)
    expect(res.headers.get("x-middleware-rewrite")).toContain(
      "/de/products/no-such-thing/not-found"
    )
    gate.result = "ok"
    const ok = await proxy(
      new NextRequest("https://shop.example.test/de/products/mug")
    )
    expect(ok.status).toBe(200)
    expect(ok.headers.get("x-middleware-rewrite")).toBeNull()
  })

  it("an unknown legal page slug is not a legal page (the route calls notFound)", () => {
    expect(isLegalPage("agb")).toBe(false)
    expect(isLegalPage("../terms")).toBe(false)
  })
})
