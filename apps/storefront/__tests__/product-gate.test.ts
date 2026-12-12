import { describe, expect, it } from "vitest"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { productGate } from "@/lib/product-gate"
import { mugProduct } from "./fixtures"

describe("productGate (404 for unpublished products)", () => {
  it("lets a displayable product through", async () => {
    expect(await productGate("nl", "demo-mug", async () => mugProduct)).toBe(
      "ok"
    )
  })

  it("flags an unknown or unpublished product (backend returns none)", async () => {
    expect(await productGate("nl", "nope", async () => null)).toBe("missing")
  })

  it("flags a product that is not displayable (no price or image)", async () => {
    const broken = { ...mugProduct, thumbnail: null, images: [] }
    expect(await productGate("de", "demo-mug", async () => broken)).toBe(
      "missing"
    )
  })

  it("never turns a backend outage into a 404", async () => {
    const down = async () => {
      throw new BackendUnavailableError(503)
    }
    expect(await productGate("nl", "demo-mug", down)).toBe("ok")
  })

  it("rethrows unexpected errors", async () => {
    const boom = async () => {
      throw new Error("boom")
    }
    await expect(productGate("nl", "x", boom)).rejects.toThrow("boom")
  })
})
