// Every place a catalogue image is shown: product page gallery (via
// CatalogueImage and toProductView), grid and cart.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/nl",
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/lib/actions", () => ({
  forgetStaleCartAction: vi.fn(),
  startCheckoutAction: vi.fn(),
  addToCartAction: vi.fn(),
}))

import { CartContents } from "@/components/CartContents"
import { CatalogueImage } from "@/components/CatalogueImage"
import { ProductGrid } from "@/components/ProductGrid"
import { nl } from "@/i18n/nl"
import { toCartView } from "@/lib/cart"
import { toProductView } from "@/lib/catalogue"
import { toImageSrc } from "@/lib/catalogue-image"
import { cartFixture, mugProduct } from "./fixtures"

const REMOTE = "https://cdn.example.com/photos/mug.webp"

beforeEach(() => {
  process.env.STOREFRONT_IMAGE_HOSTS = "cdn.example.com"
})
afterEach(() => {
  delete process.env.STOREFRONT_IMAGE_HOSTS
})

const remoteProduct = () =>
  toProductView({
    ...mugProduct,
    thumbnail: REMOTE,
    images: [
      { id: "i1", url: REMOTE },
      { id: "i2", url: "https://evil.test/x.jpg" },
      { id: "i3", url: "https://cdn.example.com/x.jpg?w=1" },
    ],
  })!

describe("CatalogueImage", () => {
  it("serves a local placeholder as-is and optimizes a remote one", () => {
    const local = renderToStaticMarkup(
      createElement(CatalogueImage, {
        src: "/demo/mug.svg",
        alt: "",
        size: 600,
        sizes: "100vw",
      })
    )
    expect(local).toContain('src="/demo/mug.svg"')
    expect(local).toContain('width="600"')
    const remote = renderToStaticMarkup(
      createElement(CatalogueImage, {
        src: REMOTE,
        alt: "Mok",
        size: 600,
        sizes: "100vw",
      })
    )
    expect(remote).toContain("/_next/image?url=")
    expect(remote).toContain(encodeURIComponent(REMOTE))
    expect(remote).toContain('sizes="100vw"')
    expect(remote).toContain('width="600"')
    expect(remote).toContain('height="600"')
    expect(remote).toContain('alt="Mok"')
  })
})

describe("product mapping (product page gallery)", () => {
  it("keeps allow-listed remote images and drops the rest", () => {
    expect(remoteProduct().images).toEqual([REMOTE])
  })

  it("drops a product whose only images are not allowed", () => {
    process.env.STOREFRONT_IMAGE_HOSTS = ""
    expect(
      toProductView({ ...mugProduct, thumbnail: REMOTE, images: [] })
    ).toBeNull()
  })
})

describe("ProductGrid", () => {
  it("renders a remote product image with sizes and fixed size", () => {
    const html = renderToStaticMarkup(
      createElement(ProductGrid, {
        locale: "nl",
        dict: nl,
        products: [remoteProduct()],
      })
    )
    expect(html).toContain(encodeURIComponent(REMOTE))
    expect(html).toContain("sizes=")
    expect(html).toContain('width="600"')
    expect(html).toContain('alt=""')
  })
})

describe("CartContents", () => {
  it("renders a remote line image at 96 px and drops a disallowed one", () => {
    const noop = async () => {}
    const withImage = (thumbnail: string) =>
      renderToStaticMarkup(
        createElement(CartContents, {
          locale: "nl",
          dict: nl,
          cart: toCartView(
            {
              ...cartFixture,
              items: (cartFixture.items ?? []).map((i) => ({
                ...i,
                thumbnail,
              })),
            },
            { products: {}, variants: {} },
            (url) => toImageSrc(url)
          ),
          notice: null,
          updateAction: noop,
          removeAction: noop,
        })
      )
    const allowed = withImage(REMOTE)
    expect(allowed).toContain(encodeURIComponent(REMOTE))
    expect(allowed).toContain('width="96"')
    const dropped = withImage("https://evil.test/x.jpg")
    expect(dropped).not.toContain("evil.test")
    expect(dropped).toContain('aria-hidden="true"')
  })
})

describe("image loading (B137-04)", () => {
  it("only the first grid image loads eagerly with high priority; the rest are lazy", () => {
    const html = renderToStaticMarkup(
      createElement(ProductGrid, {
        locale: "nl",
        dict: nl,
        products: [
          remoteProduct(),
          { ...remoteProduct(), id: "prod_2", handle: "mug-2" },
          { ...remoteProduct(), id: "prod_3", handle: "mug-3" },
        ],
      })
    )
    const imgs = html.match(/<img[^>]*>/g) ?? []
    expect(imgs).toHaveLength(3)
    expect(imgs[0]).toContain('fetchPriority="high"')
    expect(imgs[0]).not.toContain('loading="lazy"')
    for (const img of imgs.slice(1)) {
      expect(img).toContain('loading="lazy"')
      expect(img).not.toContain("fetchPriority")
    }
  })

  it("a non-priority catalogue image is lazy and has a fixed size", () => {
    const html = renderToStaticMarkup(
      createElement(CatalogueImage, {
        src: "/demo/mug.svg",
        alt: "",
        size: 96,
        sizes: "96px",
      })
    )
    expect(html).toContain('loading="lazy"')
    expect(html).toContain('width="96"')
    expect(html).toContain('height="96"')
  })
})
