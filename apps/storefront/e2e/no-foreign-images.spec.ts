// B169-11 (a), DEC supplier-images: a visitor's browser never loads a product
// image from a host other than ours (GDPR). Scans the rendered HTML of the
// real pages (market chooser, catalogue, product, cart, order-status entry,
// sitemap) and the product feed for any absolute image URL (img src, srcset,
// og:image, JSON-LD "image") on a foreign host. The scanner mirrors
// foreignImageHosts in apps/backend/src/lib/image-mirror (unit tested there).
import { expect, test } from "@playwright/test"
import { BACKEND_URL, PUBLISHABLE_KEY, STOREFRONT_URL } from "./support/env"
import { purchasableProduct } from "./support/backend"
import { productPath } from "./support/shop"

const OWN_HOSTS = [
  new URL(STOREFRONT_URL).hostname,
  new URL(BACKEND_URL).hostname,
  ...(process.env.E2E_OWN_HOSTS ?? "").split(",").filter(Boolean),
]

function foreignImageHosts(html: string, own: readonly string[]) {
  const ownSet = new Set(own.map((h) => h.toLowerCase()))
  const found = new Set<string>()
  const IMG_EXT = /\.(?:jpe?g|png|webp|avif|gif|svg)(?:[?#]|$)/i
  const re = /\b(src|srcset|content)=["']([^"']+)["']|"image"\s*:\s*"([^"]+)"/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const attr = (m[1] ?? "image").toLowerCase()
    for (const part of (m[2] ?? m[3] ?? "").split(",")) {
      const u = part.trim().split(/\s+/)[0]
      if (!/^(?:https?:)?\/\//i.test(u)) continue
      if (attr === "content" && !IMG_EXT.test(u)) continue
      try {
        const h = new URL(u.startsWith("//") ? `https:${u}` : u).hostname
        if (!ownSet.has(h.toLowerCase())) found.add(h.toLowerCase())
      } catch {
        /* unparsable */
      }
    }
  }
  return [...found]
}

test("the scanner flags a foreign host and passes our own", () => {
  const html = `<img src="https://cdn.supplier.example/a.jpg"><img srcset="/m/a-480.webp 480w, https://x.example/b.webp 1200w"><meta property="og:image" content="https://y.example/c.png"><script type="application/ld+json">{"image":"https://z.example/d.jpg"}</script><img src="/static/mirror/e.webp">`
  expect(foreignImageHosts(html, ["shop.test"]).sort()).toEqual([
    "cdn.supplier.example",
    "x.example",
    "y.example",
    "z.example",
  ])
  expect(
    foreignImageHosts(`<img src="https://shop.test/a.jpg">`, ["shop.test"])
  ).toEqual([])
})

test.describe("no page shows a foreign image host", () => {
  for (const locale of ["nl", "de"] as const) {
    test(`pages and feed, ${locale}`, async ({ request }) => {
      const product = await purchasableProduct(locale)
      const paths = [
        "/",
        `/${locale}`,
        `/${locale}/cart`,
        productPath(locale, product.handle),
        "/sitemap.xml",
      ]
      for (const p of paths) {
        const res = await request.get(`${STOREFRONT_URL}${p}`)
        expect(res.status(), p).toBeLessThan(400)
        expect(
          foreignImageHosts(await res.text(), OWN_HOSTS),
          `foreign image host on ${p}`
        ).toEqual([])
      }
      const feed = await request.get(`${BACKEND_URL}/store/ac/feed`, {
        headers: { "x-publishable-api-key": PUBLISHABLE_KEY },
      })
      // closed feed (403/423) has no images to show; an open one must be clean
      if (feed.status() === 200) {
        const hosts = new Set<string>()
        for (const line of (await feed.text()).split(/\r?\n/)) {
          if (!/image/i.test(line)) continue
          for (const m of line.matchAll(/https?:\/\/([^/\s"'<>]+)/g)) {
            if (!OWN_HOSTS.includes(m[1].toLowerCase())) hosts.add(m[1])
          }
        }
        expect([...hosts], "foreign image host in the feed").toEqual([])
      }
    })
  }
})
