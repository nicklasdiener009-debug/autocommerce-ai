import { statusLinkFor } from "../customer-container"
import { ORDER_ACCESS_MODULE } from "../../order-access"
import { STORE_LAUNCH_MODULE } from "../../store-launch/setup"
import { verifyOrderLink } from "../../../lib/order-link"

/** AG-016-05: the signed order-status link a mail carries. */
const REF = "AbCdEfGhIjKlMnOpQrStUv"
const SECRET = "m".repeat(40)

function world(over: { url?: string | null; ref?: string | null } = {}) {
  const url = "url" in over ? over.url : "https://shop.example/some/path"
  const ref = "ref" in over ? over.ref : REF
  const registry: Record<string, unknown> = {
    [STORE_LAUNCH_MODULE]: {
      findStoreByChannel: async () => ({ id: "st_1", storefront_url: url }),
    },
    [ORDER_ACCESS_MODULE]: {
      findByCart: async () => (ref ? { order_ref: ref } : null),
    },
  }
  const query = {
    graph: async () => ({ data: [{ cart_id: "cart_1" }] }),
  }
  return statusLinkFor({ resolve: (k) => registry[k] }, query)
}

describe("statusLinkFor", () => {
  const prev = process.env.ORDER_LINK_SECRET
  beforeEach(() => {
    process.env.ORDER_LINK_SECRET = SECRET
  })
  afterAll(() => {
    if (prev === undefined) delete process.env.ORDER_LINK_SECRET
    else process.env.ORDER_LINK_SECRET = prev
  })

  it("builds a verifiable link on the store's https origin, in the order's language", async () => {
    const link = await world()("order_1", "sc_a", "de-DE")
    const u = new URL(link!)
    expect(u.origin).toBe("https://shop.example")
    expect(u.pathname).toBe(`/de/order/${REF}/link`)
    expect(
      verifyOrderLink(REF, u.searchParams.get("k"), Date.now() / 1000)
    ).toBe(true)
  })

  it("gives no link without https storefront, reference or secret", async () => {
    expect(
      await world({ url: "http://shop.example" })("o", "sc", "nl-NL")
    ).toBeNull()
    expect(await world({ url: null })("o", "sc", "nl-NL")).toBeNull()
    expect(await world({ ref: null })("o", "sc", "nl-NL")).toBeNull()
    delete process.env.ORDER_LINK_SECRET
    expect(await world()("o", "sc", "nl-NL")).toBeNull()
  })

  it("never throws", async () => {
    const f = statusLinkFor(
      {
        resolve: () => {
          throw new Error("boom")
        },
      },
      { graph: async () => ({ data: [] }) }
    )
    expect(await f("o", "sc", "nl-NL")).toBeNull()
  })
})
