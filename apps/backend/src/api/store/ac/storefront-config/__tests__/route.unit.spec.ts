import { DEFAULT_STOREFRONT_CONFIG } from "../../../../../lib/store-registry"
import { GET } from "../route"
import {
  STOREFRONT_CONFIG_PATH,
  storefrontConfigKey,
  storefrontConfigLimit,
  storefrontConfigRateLimit,
} from "../shared"

/** Store route unit test: the store comes only from the key's single sales channel. */
const entry = (status: string) => ({
  store_id: "acstore_a",
  sales_channel_id: "sc_a",
  brand: "A",
  niche: "secret niche",
  status,
  markets: ["nl"],
  languages: ["nl-NL"],
  currencies: ["eur"],
  policy_refs: { terms: "secret-ref" },
  storefront_config: DEFAULT_STOREFRONT_CONFIG,
})

function call(channels: unknown, found: unknown = entry("active")) {
  const lookups: string[] = []
  const req: any = {
    publishable_key_context:
      channels === undefined ? undefined : { sales_channel_ids: channels },
    query: { store_id: "acstore_b" },
    scope: {
      resolve: () => ({
        findEntryByChannel: async (id: string) => {
          lookups.push(id)
          return found
        },
      }),
    },
  }
  const res: any = { statusCode: 200, headers: {} as Record<string, string> }
  res.status = (c: number) => ((res.statusCode = c), res)
  res.set = (k: string, v: string) => ((res.headers[k] = v), res)
  res.json = (b: unknown) => ((res.body = b), res)
  return GET(req, res).then(() => ({ res, lookups }))
}

describe("GET /store/ac/storefront-config", () => {
  it("serves the key's own store, allow-listed, ignoring query parameters", async () => {
    const { res, lookups } = await call(["sc_a"])
    expect([
      res.statusCode,
      res.body.storefront_config.store_id,
      res.headers["Cache-Control"],
    ]).toEqual([200, "acstore_a", "no-store"])
    expect(lookups).toEqual(["sc_a"])
    expect(JSON.stringify(res.body)).not.toMatch(/secret/)
  })

  it.each([[undefined], [[]], [["sc_a", "sc_b"]], [[42]], ["sc_a"]])(
    "refuses key context %j",
    async (channels) => {
      const { res, lookups } = await call(channels)
      expect([res.statusCode, res.body.code]).toEqual([
        400,
        "publishable_key_scope_invalid",
      ])
      expect(lookups).toEqual([])
    }
  )

  it.each([[null], [entry("draft")], [entry("archived")]])(
    "is 404 for an unregistered, draft or archived store",
    async (found) => {
      const { res } = await call(["sc_a"], found)
      expect([res.statusCode, res.body.code]).toEqual([404, "store_not_found"])
    }
  )

  it.each([["staging"], ["paused"]])(
    "serves a %s store with its status",
    async (status) => {
      const { res } = await call(["sc_a"], entry(status))
      expect([res.statusCode, res.body.storefront_config.status]).toEqual([
        200,
        status,
      ])
    }
  )
})

describe("storefront config limiter", () => {
  it("is a middleware on the store path", () => {
    expect(STOREFRONT_CONFIG_PATH).toBe("/store/ac/storefront-config")
    expect(typeof storefrontConfigRateLimit).toBe("function")
    const before = process.env.STOREFRONT_CONFIG_RATE_LIMIT
    delete process.env.STOREFRONT_CONFIG_RATE_LIMIT
    expect(storefrontConfigLimit()).toBe(120)
    if (before === undefined) delete process.env.STOREFRONT_CONFIG_RATE_LIMIT
    else process.env.STOREFRONT_CONFIG_RATE_LIMIT = before
    expect(
      typeof storefrontConfigKey({
        ip: "10.0.0.1",
        headers: {},
        socket: {},
      } as any)
    ).toBe("string")
  })

  it("keys IPv6 clients by their /64, so one prefix shares one counter", () => {
    const at = (remoteAddress: string) =>
      storefrontConfigKey({ headers: {}, socket: { remoteAddress } } as any)
    expect(at("2001:db8:1:2::1")).toBe(at("2001:db8:1:2:ffff::9"))
    expect(at("2001:db8:1:2::1")).not.toBe(at("2001:db8:1:3::1"))
    expect(at("10.0.0.1")).toBe("10.0.0.1")
  })
})
