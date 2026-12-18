import { beforeEach, describe, expect, it, vi } from "vitest"

const storeFetch = vi.fn()
vi.mock("@/lib/medusa/client", () => ({
  BackendUnavailableError: class extends Error {},
  storeFetch: (...args: unknown[]) => storeFetch(...args),
}))

import {
  getProductByHandle,
  getRegion,
  PRODUCTS_TTL_MS,
  resetProductMemo,
  resetRegionsCache,
  REGIONS_TTL_MS,
} from "@/lib/store"

const regions = [
  {
    id: "reg_nl",
    name: "NL",
    currency_code: "eur",
    countries: [{ iso_2: "nl" }],
  },
  {
    id: "reg_de",
    name: "DE",
    currency_code: "eur",
    countries: [{ iso_2: "de" }],
  },
]

describe("getRegion cache (AG-015-30)", () => {
  beforeEach(() => {
    resetRegionsCache()
    storeFetch.mockReset()
    vi.useRealTimers()
  })

  it("serves both locales and concurrent calls from one backend request", async () => {
    storeFetch.mockResolvedValue({
      ok: true,
      status: 200,
      data: { regions },
      code: null,
    })
    const [nl, de, nl2] = await Promise.all([
      getRegion("nl"),
      getRegion("de"),
      getRegion("nl"),
    ])
    expect(nl?.id).toBe("reg_nl")
    expect(de?.id).toBe("reg_de")
    expect(nl2?.id).toBe("reg_nl")
    expect(storeFetch).toHaveBeenCalledTimes(1)
  })

  it("asks again after the TTL", async () => {
    vi.useFakeTimers()
    storeFetch.mockResolvedValue({
      ok: true,
      status: 200,
      data: { regions },
      code: null,
    })
    await getRegion("nl")
    vi.advanceTimersByTime(REGIONS_TTL_MS + 1)
    await getRegion("nl")
    expect(storeFetch).toHaveBeenCalledTimes(2)
  })

  it("never caches a failed answer", async () => {
    storeFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      data: null,
      code: null,
    })
    expect(await getRegion("nl")).toBeNull()
    storeFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { regions },
      code: null,
    })
    expect((await getRegion("nl"))?.id).toBe("reg_nl")
    expect(storeFetch).toHaveBeenCalledTimes(2)
  })
})

describe("product memo (AG-015-30)", () => {
  const regionsOk = { ok: true, status: 200, data: { regions }, code: null }
  const productsOk = (handle: string) => ({
    ok: true,
    status: 200,
    data: { products: [{ id: "prod_1", handle }] },
    code: null,
  })
  const productCalls = () =>
    storeFetch.mock.calls.filter((c) =>
      String(c[0]).includes("/store/products")
    )

  beforeEach(() => {
    resetRegionsCache()
    resetProductMemo()
    storeFetch.mockReset()
    vi.useRealTimers()
  })

  it("shares one backend read between concurrent and repeated calls, then expires", async () => {
    vi.useFakeTimers()
    storeFetch.mockImplementation(async (path: string) =>
      path.includes("/store/regions") ? regionsOk : productsOk("mug")
    )
    await Promise.all([
      getProductByHandle("nl", "mug"),
      getProductByHandle("nl", "mug"),
    ])
    await getProductByHandle("nl", "mug")
    expect(productCalls()).toHaveLength(1)
    vi.advanceTimersByTime(PRODUCTS_TTL_MS + 1)
    await getProductByHandle("nl", "mug")
    expect(productCalls()).toHaveLength(2)
  })

  it("does not cache a missing product", async () => {
    storeFetch.mockImplementation(async (path: string) =>
      path.includes("/store/regions")
        ? regionsOk
        : { ok: true, status: 200, data: { products: [] }, code: null }
    )
    expect(await getProductByHandle("nl", "gone")).toBeNull()
    expect(await getProductByHandle("nl", "gone")).toBeNull()
    expect(productCalls()).toHaveLength(2)
  })
})
