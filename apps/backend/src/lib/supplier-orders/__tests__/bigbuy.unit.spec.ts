import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  BigbuyOrderConnector,
  bigbuyConnectorFromEnv,
  type BigbuyHttpRequest,
  type BigbuyTransport,
} from "../bigbuy"
import { SupplierOrderError } from "../errors"
import {
  contractRequest,
  describeConnectorContract,
} from "./connector-contract"

const fx = (n: string) =>
  readFileSync(join(__dirname, "fixtures/bigbuy", n), "utf8")
const ENV = { SUPPLIER_API_HOSTS: "api.bigbuy.test" }
const DEST = {
  first_name: "A",
  last_name: "B",
  street: "Straat 1",
  postcode: "1011AB",
  town: "Amsterdam",
  country: "NL",
}

function fake(
  overrides?: (
    r: BigbuyHttpRequest
  ) => Promise<{ status: number; body: string }> | null
) {
  const calls: BigbuyHttpRequest[] = []
  const transport: BigbuyTransport = async (r) => {
    calls.push(r)
    const o = overrides?.(r)
    if (o) return o
    if (r.method === "POST")
      return { status: 200, body: fx("order-created.json") }
    if (r.url.endsWith("/rest/order/900123.json"))
      return { status: 200, body: fx("order-created.json") }
    if (r.url.endsWith("/rest/tracking/order/900123.json"))
      return { status: 200, body: fx("tracking.json") }
    return { status: 404, body: "" }
  }
  return { calls, transport }
}
const make = (f = fake(), dest: typeof DEST | null = DEST) =>
  new BigbuyOrderConnector({
    baseUrl: "https://api.bigbuy.test",
    getToken: () => "tok_FAKE" + "SECRET",
    transport: f.transport,
    resolveDestination: async () => dest,
    env: ENV,
    supplierHosts: ["api.bigbuy.test"],
  })

describeConnectorContract("bigbuy (fixtures)", () => make())

describe("bigbuy adapter", () => {
  const opts = { idempotency_key: "so:1:v1", timeout_ms: 5000 }

  it("is disabled unless BIGBUY_ENABLED=1 and config is complete", () => {
    const d = {
      transport: fake().transport,
      resolveDestination: async () => DEST,
    }
    expect(bigbuyConnectorFromEnv({}, d)).toBeNull()
    expect(bigbuyConnectorFromEnv({ BIGBUY_ENABLED: "1" }, d)).toBeNull()
    expect(
      bigbuyConnectorFromEnv(
        {
          BIGBUY_ENABLED: "0",
          BIGBUY_API_BASE_URL: "https://api.bigbuy.test",
          BIGBUY_API_TOKEN: "x",
        },
        d
      )
    ).toBeNull()
  })

  it("rejects a base URL outside the allow-list or not https", () => {
    for (const baseUrl of [
      "https://evil.test",
      "http://api.bigbuy.test",
      "https://api.bigbuy.test:8443",
    ]) {
      expect(
        () =>
          new BigbuyOrderConnector({
            baseUrl,
            getToken: () => "t",
            transport: fake().transport,
            resolveDestination: async () => DEST,
            env: ENV,
          })
      ).toThrow(SupplierOrderError)
    }
  })

  it("sends the idempotency key as reference, bearer token, only to the base host", async () => {
    const f = fake()
    await make(f).createOrder(contractRequest(1), opts)
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0].url.startsWith("https://api.bigbuy.test/")).toBe(true)
    expect(f.calls[0].headers.authorization).toMatch(/^Bearer /)
    expect(JSON.parse(f.calls[0].body!).order.internalReference).toBe("so:1:v1")
  })

  it("does not auto-retry: a transport failure is maybe_sent, one call only", async () => {
    const f = fake(() =>
      Promise.reject(new Error("socket token tok_FAKE" + "SECRET"))
    )
    const e = await make(f)
      .createOrder(contractRequest(1), opts)
      .catch((x) => x)
    expect(e).toMatchObject({ outcome: "maybe_sent", retryable: false })
    expect(String(e.message)).not.toContain("SECRET")
    expect(f.calls).toHaveLength(1)
  })

  it("maps 5xx/429 to maybe_sent, 401 to rejected, garbage to invalid_response", async () => {
    const cases: [number, string, string][] = [
      [503, "", "maybe_sent"],
      [429, "", "maybe_sent"],
      [401, "", "rejected"],
      [400, "", "rejected"],
      [422, "", "rejected"],
      [408, "", "maybe_sent"],
      [409, "", "maybe_sent"],
      [425, "", "maybe_sent"],
      [418, "", "maybe_sent"],
      [200, "<html>", "invalid_response"],
      [200, '{"id":42}', "invalid_response"],
    ]
    for (const [status, body, outcome] of cases) {
      const f = fake(() => Promise.resolve({ status, body }))
      const e = await make(f)
        .createOrder(contractRequest(1), opts)
        .catch((x) => x)
      expect(e).toMatchObject({ outcome })
    }
  })

  it("never sends when the destination is missing or in another country", async () => {
    for (const dest of [null, { ...DEST, country: "DE" }]) {
      const f = fake()
      const e = await make(f, dest)
        .createOrder(contractRequest(1), opts)
        .catch((x) => x)
      expect(e).toMatchObject({ outcome: "definitely_not_sent" })
      expect(f.calls).toHaveLength(0)
    }
  })

  it("returns tracking and fulfilments from the fixture and treats a 404 as empty", async () => {
    const c = make()
    const t = await c.getTracking({ external_order_ref: "900123" })
    expect(t[0]).toMatchObject({ status: "in_transit", raw_code: "in_transit" })
    const fu = await c.getFulfilments({ external_order_ref: "900123" })
    expect(fu[0]).toMatchObject({
      carrier_code: "dhl",
      tracking_number: "JJD0001234567",
    })
    expect(await c.getTracking({ external_order_ref: "nope" })).toEqual([])
  })

  it("encodes the order reference in the path (no path injection)", async () => {
    const f = fake()
    await make(f)
      .getOrder({ external_order_ref: "../../admin" })
      .catch(() => null)
    expect(f.calls[0].url).toContain("..%2F..%2Fadmin")
  })
})
