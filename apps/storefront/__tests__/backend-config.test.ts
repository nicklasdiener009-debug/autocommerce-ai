import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("next/headers", () => ({ headers: async () => new Headers() }))

import { backendConfig } from "../lib/medusa/client"

// AG-015-42 (F-03): one image serves several stores, so the key is read at
// run time. The values are fake and built by concatenation.
const KEY = "pk_" + "test_" + "x".repeat(16)

describe("backendConfig", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("reads the publishable key and backend URL from the environment at call time", () => {
    vi.stubEnv("NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY", KEY)
    vi.stubEnv("NEXT_PUBLIC_MEDUSA_BACKEND_URL", "http://backend:9000///")
    expect(backendConfig()).toEqual({
      baseUrl: "http://backend:9000",
      publishableKey: KEY,
    })
    vi.stubEnv("NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY", KEY + "2")
    expect(backendConfig().publishableKey).toBe(KEY + "2")
  })

  it("falls back to localhost and an empty key", () => {
    vi.stubEnv("NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY", "")
    vi.stubEnv("NEXT_PUBLIC_MEDUSA_BACKEND_URL", "")
    // empty strings are values; unset ones fall back
    vi.unstubAllEnvs()
    delete process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL
    delete process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY
    expect(backendConfig()).toEqual({
      baseUrl: "http://localhost:9000",
      publishableKey: "",
    })
  })
})
