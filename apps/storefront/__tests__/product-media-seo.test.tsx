// B146-04: demo product images (size, format, alt text nl/de), the next/image
// host allow-list, and title, description and h1 on every product page in
// both locales.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { isValidElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const root = vi.hoisted(() => ({ locale: "nl" }))
vi.mock("next/root-params", () => ({ locale: async () => root.locale }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/nl",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND")
  },
}))
vi.mock("@/lib/actions", () => ({ addToCartAction: vi.fn() }))
const products = vi.hoisted(() => ({ byKey: new Map<string, unknown>() }))
vi.mock("@/lib/store", () => ({
  getProductByHandle: async (locale: string, handle: string) =>
    products.byKey.get(`${locale}/${handle}`) ?? null,
}))

import ProductPage, {
  generateMetadata,
} from "@/app/[locale]/products/[handle]/page"
import { fill } from "@/i18n"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import { buildImageConfig } from "@/next.config"

const PUBLIC = new URL("../public/", import.meta.url)
const CATALOGUE = readFileSync(
  new URL("../../backend/src/scripts/demo-catalogue.ts", import.meta.url),
  "utf8"
)

/** Demo products as written in the backend seed catalogue. */
type Demo = {
  handle: string
  status: string
  image: string
  nl: Record<string, string>
  de: Record<string, string>
}
const DEMO: Demo[] = CATALOGUE.split(
  /\n  \{\n(?:    \/\/[^\n]*\n)*    handle: /
)
  .slice(1)
  .map((chunk) => {
    const handle = chunk.match(/^"([^"]+)"/)![1]
    const image = chunk.match(/image: "([^"]+)"/)![1]
    const status = chunk.match(/status: "([^"]+)"/)![1]
    const text = (lang: "nl" | "de") => {
      const block = chunk.match(
        new RegExp(`\\n    ${lang}: \\{([\\s\\S]*?)\\n    \\}`)
      )![1]
      const field = (k: string) =>
        (block.match(new RegExp(`${k}:\\s*\\n?\\s*"((?:[^"\\\\]|\\\\.)*)"`)) ??
          [])[1] ?? ""
      return {
        title: field("title"),
        subtitle: field("subtitle"),
        description: field("description"),
      }
    }
    return { handle, status, image, nl: text("nl"), de: text("de") }
  })

const MAX_BYTES = 200 * 1024

describe("demo product images (B146-04 a)", () => {
  it("the seed catalogue was parsed", () => {
    expect(DEMO.length).toBeGreaterThanOrEqual(8)
  })

  it.each(DEMO.map((d) => [d.handle, d.image]))(
    "%s: image %s exists locally, is small and of an allowed format",
    (_handle, image) => {
      expect(image).toMatch(/^\/demo\/[a-z0-9-]+\.(svg|webp|avif)$/)
      const file = new URL(image.slice(1), PUBLIC)
      expect(existsSync(file)).toBe(true)
      expect(statSync(file).size).toBeLessThanOrEqual(MAX_BYTES)
    }
  )

  it("public/demo holds only small svg (local placeholders), webp or avif files", () => {
    for (const name of readdirSync(new URL("demo/", PUBLIC))) {
      expect(name).toMatch(/\.(svg|webp|avif)$/)
      const file = new URL(`demo/${name}`, PUBLIC)
      expect(statSync(file).size, name).toBeLessThanOrEqual(MAX_BYTES)
      if (name.endsWith(".svg")) {
        // served as-is (unoptimized): no script, handlers or external refs
        const svg = readFileSync(file, "utf8")
        expect(svg, name).not.toMatch(
          /<script|\son\w+=|href="(?!#)|<foreignObject/i
        )
      }
    }
  })

  it.each(DEMO.map((d) => [d.handle, d]))(
    "%s: alt text exists in nl and de",
    (_handle, d) => {
      for (const [dict, t] of [
        [nl, d.nl],
        [de, d.de],
      ] as const) {
        expect(dict.product.imageAlt).toContain("{title}")
        expect(t.title.trim().length).toBeGreaterThan(2)
        const alt = fill(dict.product.imageAlt, { title: t.title })
        expect(alt).toContain(t.title)
        expect(alt).not.toMatch(/\{|\}/)
      }
    }
  )
})

describe("next/image allow-list (B146-04 b)", () => {
  it("remote patterns are exactly the env hosts, https only, no wildcard or port", () => {
    const raw = "cdn.example.com, IMG.example.org,cdn.example.com"
    const { hosts, images } = buildImageConfig(raw)
    expect(hosts).toEqual(["cdn.example.com", "img.example.org"])
    expect(images.remotePatterns.map((p) => p.hostname)).toEqual(hosts)
    for (const p of images.remotePatterns) {
      expect(p.protocol).toBe("https")
      expect(p.hostname).not.toContain("*")
      expect((p as { port?: string }).port ?? "").toBe("")
    }
    expect(images.formats).toEqual(["image/avif", "image/webp"])
    expect(images.dangerouslyAllowSVG).toBe(false)
    expect(images.dangerouslyAllowLocalIP).toBe(false)
  })

  it("wildcards and unset values never widen the list", () => {
    for (const bad of ["*", "*.example.com", "**", "cdn.*.com"])
      expect(() => buildImageConfig(bad)).toThrow(/wildcard|host name/)
    expect(buildImageConfig(undefined).images.remotePatterns).toEqual([])
    expect(buildImageConfig("").images.remotePatterns).toEqual([])
  })

  it("the loaded config uses CATALOGUE_IMAGE_HOSTS and exposes the same list to pages", async () => {
    vi.resetModules()
    vi.stubEnv("CATALOGUE_IMAGE_HOSTS", "cdn.example.com")
    const mod = await import("@/next.config")
    vi.unstubAllEnvs()
    const cfg = mod.default
    expect(cfg.images?.remotePatterns).toEqual([
      expect.objectContaining({
        protocol: "https",
        hostname: "cdn.example.com",
      }),
    ])
    expect(cfg.env?.STOREFRONT_IMAGE_HOSTS).toBe("cdn.example.com")
  })
})

/** Resolve async server components so renderToStaticMarkup can render the tree. */
async function resolve(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolve))
  if (!isValidElement(node)) return node
  const el = node as React.ReactElement<{ children?: ReactNode }>
  if (
    typeof el.type === "function" &&
    el.type.constructor.name === "AsyncFunction"
  ) {
    return resolve(
      await (el.type as (p: unknown) => Promise<ReactNode>)(el.props)
    )
  }
  if (el.props && "children" in el.props) {
    const children = await resolve(el.props.children)
    return { ...el, props: { ...el.props, children } } as ReactNode
  }
  return el
}

const storeProduct = (d: Demo, lang: "nl" | "de") => ({
  id: `prod_${d.handle}`,
  handle: d.handle,
  title: d[lang].title,
  subtitle: d[lang].subtitle,
  description: d[lang].description,
  thumbnail: d.image,
  images: [{ id: "img_1", url: d.image }],
  options: [{ id: "opt_1", title: "x", values: [{ id: "v1", value: "x" }] }],
  variants: [
    {
      id: `var_${d.handle}`,
      title: "x",
      sku: `SKU-${d.handle}`,
      manage_inventory: true,
      allow_backorder: false,
      inventory_quantity: 5,
      options: [{ id: "ov1", value: "x", option_id: "opt_1" }],
      calculated_price: { calculated_amount: 10, currency_code: "eur" },
    },
  ],
})

describe("product pages: title, description, h1 (B146-04 c)", () => {
  beforeEach(() => {
    products.byKey.clear()
    for (const d of DEMO)
      for (const lang of ["nl", "de"] as const)
        products.byKey.set(`${lang}/${d.handle}`, storeProduct(d, lang))
  })

  for (const lang of ["nl", "de"] as const) {
    it(`${lang}: every demo product page has a title, a description and one h1`, async () => {
      root.locale = lang
      const dict = lang === "nl" ? nl : de
      // drafts never reach the store (product gate), so only published pages
      for (const d of DEMO.filter((x) => x.status === "published")) {
        const params = Promise.resolve({ locale: lang, handle: d.handle })
        const meta = await generateMetadata({ params } as never)
        expect(meta.title, d.handle).toBe(d[lang].title)
        expect(String(meta.description ?? "").length, d.handle).toBeGreaterThan(
          10
        )
        expect(String(meta.description).length).toBeLessThanOrEqual(160)
        const html = renderToStaticMarkup(
          (await resolve(await ProductPage({ params } as never))) as never
        )
        const h1 = [...html.matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)]
        expect(
          h1.map((m) => m[1]),
          d.handle
        ).toEqual([d[lang].title])
        expect(html).toContain(
          `alt="${fill(dict.product.imageAlt, { title: d[lang].title })}"`
        )
      }
    })
  }

  it("an unknown handle has no metadata and the page answers notFound", async () => {
    root.locale = "nl"
    const params = Promise.resolve({ locale: "nl", handle: "no-such" })
    expect(await generateMetadata({ params } as never)).toEqual({})
    await expect(
      resolve(await ProductPage({ params } as never))
    ).rejects.toThrow("NEXT_NOT_FOUND")
  })
})
