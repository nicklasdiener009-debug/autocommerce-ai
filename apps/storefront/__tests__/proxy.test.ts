import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const productGate = vi.fn()
vi.mock("@/lib/product-gate", () => ({
  productGate: (...a: unknown[]) => productGate(...a),
}))

import { proxy } from "../proxy"

const call = (path: string) =>
  proxy(new NextRequest(`http://localhost:8000${path}`))

describe("storefront proxy (B136-07 IR-179 H1)", () => {
  beforeEach(() => {
    productGate.mockReset()
    productGate.mockResolvedValue("missing")
    delete process.env.MAINTENANCE_MODE
  })

  it("passes non-product locale pages through without the product gate", async () => {
    for (const p of [
      "/nl/order/abc",
      "/nl/legal/privacy",
      "/de/checkout/return",
      "/nl/checkout/cancelled",
      "/nl/service/cancel",
      "/nl/newsletter/confirm",
      "/nl/order/abc/request/return",
    ]) {
      const res = await call(p)
      expect(res.status, p).toBe(200)
      expect(res.headers.get("x-middleware-rewrite"), p).toBeNull()
    }
    expect(productGate).not.toHaveBeenCalled()
  })

  it("keeps the 404 rewrite for a missing product", async () => {
    const res = await call("/nl/products/x")
    expect(productGate).toHaveBeenCalledWith("nl", "x")
    expect(res.status).toBe(404)
    expect(res.headers.get("x-middleware-rewrite")).toContain(
      "/nl/products/x/not-found"
    )
  })

  it("passes an existing product and deeper product paths", async () => {
    productGate.mockResolvedValue("ok")
    expect((await call("/nl/products/x")).status).toBe(200)
    productGate.mockClear()
    expect((await call("/nl/products/x/not-found")).status).toBe(200)
    expect(productGate).not.toHaveBeenCalled()
  })

  it("maintenance answers 503 except health and static assets", async () => {
    process.env.MAINTENANCE_MODE = "1"
    expect((await call("/nl/order/abc")).status).toBe(503)
    expect((await call("/healthz")).status).toBe(200)
    expect((await call("/_next/static/a.js")).status).toBe(200)
  })
})
