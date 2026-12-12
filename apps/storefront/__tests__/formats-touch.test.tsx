// B132-05: nl/de date formats via Intl (stable time zone) and 44px touch-link class on inline links.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { localeTag } from "@/i18n/config"

const root = join(__dirname, "..")
const read = (p: string) => readFileSync(join(root, p), "utf8")

describe("date formats", () => {
  const date = new Date("2026-12-12T23:30:00Z") // 00:30 on the 13th in Amsterdam
  const fmt = (l: "nl" | "de") =>
    new Intl.DateTimeFormat(localeTag[l], {
      dateStyle: "long",
      timeZone: "Europe/Amsterdam",
    }).format(date)

  it("uses locale month names and the market time zone", () => {
    expect(fmt("nl")).toBe("13 december 2026")
    expect(fmt("de")).toBe("13. Dezember 2026")
  })

  it("PaymentStatus pins the time zone so server and browser agree", () => {
    expect(read("components/PaymentStatus.tsx")).toContain(
      'timeZone: "Europe/Amsterdam"'
    )
  })
})

describe("touch targets", () => {
  it("defines a 44px touch-link utility", () => {
    const css = read("app/globals.css")
    expect(css).toMatch(/\.touch-link\s*\{[^}]*min-height:\s*44px/)
  })

  it.each([
    "components/CartContents.tsx",
    "components/ProductPurchase.tsx",
    "app/[locale]/checkout/page.tsx",
  ])("inline link in %s uses it", (file) => {
    expect(read(file)).toContain("touch-link")
  })
})

describe("retry on backend unavailable", () => {
  it.each([
    "app/[locale]/page.tsx",
    "app/[locale]/cart/page.tsx",
    "app/[locale]/checkout/page.tsx",
    "app/[locale]/products/[handle]/page.tsx",
  ])("%s offers a retry button", (file) => {
    expect(read(file)).toContain("<RetryButton")
  })
})
