import { beforeEach, describe, expect, it, vi } from "vitest"

const storeFetch = vi.fn()
vi.mock("@/lib/medusa/client", () => ({
  BackendUnavailableError: class extends Error {},
  storeFetch: (...args: unknown[]) => storeFetch(...args),
}))

import { getRedirectHandle } from "@/lib/store"

describe("old import handle redirect (B127-07)", () => {
  beforeEach(() => storeFetch.mockReset())

  it("returns the new handle from the backend", async () => {
    storeFetch.mockResolvedValue({
      ok: true,
      status: 200,
      data: { handle: "becher-0a1b2c3d" },
      code: null,
    })
    expect(await getRedirectHandle("nl", "imp-acme-sup-77")).toBe(
      "becher-0a1b2c3d"
    )
    expect(storeFetch.mock.calls[0][0]).toBe(
      "/store/ac/product-redirect?handle=imp-acme-sup-77"
    )
  })

  it("ignores unknown, unsafe or self handles and never asks for an invalid one", async () => {
    storeFetch.mockResolvedValue({
      ok: false,
      status: 404,
      data: null,
      code: "not_found",
    })
    expect(await getRedirectHandle("nl", "imp-x-1")).toBeNull()
    storeFetch.mockResolvedValue({
      ok: true,
      status: 200,
      data: { handle: "//evil.example" },
      code: null,
    })
    expect(await getRedirectHandle("nl", "imp-x-2")).toBeNull()
    storeFetch.mockResolvedValue({
      ok: true,
      status: 200,
      data: { handle: "imp-x-3" },
      code: null,
    })
    expect(await getRedirectHandle("nl", "imp-x-3")).toBeNull()
    storeFetch.mockClear()
    expect(await getRedirectHandle("nl", "../admin")).toBeNull()
    expect(storeFetch).not.toHaveBeenCalled()
  })
})
