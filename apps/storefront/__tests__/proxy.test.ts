import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/product-gate", () => ({ productGate: vi.fn(async () => "missing") }))

import { NextRequest } from "next/server"
import { productGate } from "@/lib/product-gate"
import { config, proxy } from "../proxy"

describe("proxy product gate (IR-179 H1 regression)", () => {
  it("matcher covers only product pages", () => {
    expect(config.matcher).toEqual(["/(nl|de)/products/:handle"])
  })
  it("non-product 3-segment paths never reach the gate", async () => {
    for (const p of ["/nl/order/abc", "/nl/legal/privacy", "/nl/checkout/return", "/de/service/cancel"]) {
      const r = await proxy(new NextRequest(`http://x${p}`))
      expect(r.headers.get("x-middleware-rewrite")).toBeNull()
    }
    expect(productGate).not.toHaveBeenCalled()
  })
  it("a missing product is rewritten to a 404", async () => {
    const r = await proxy(new NextRequest("http://x/nl/products/nope"))
    expect(r.status).toBe(404)
    expect(r.headers.get("x-middleware-rewrite")).toContain("/nl/products/nope/not-found")
  })
})
