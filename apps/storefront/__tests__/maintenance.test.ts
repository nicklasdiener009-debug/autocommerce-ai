import { describe, expect, it } from "vitest"
import { maintenanceResponse } from "@/lib/maintenance"

const on = { MAINTENANCE_MODE: "1" }

describe("maintenance mode", () => {
  it("passes when off", () => {
    expect(maintenanceResponse("/nl", null, {})).toBeNull()
    expect(
      maintenanceResponse("/nl", null, { MAINTENANCE_MODE: "0" })
    ).toBeNull()
  })

  it("answers 503 with Retry-After, in nl and de", async () => {
    const nl = maintenanceResponse("/nl/cart", "1.2.3.4", on)!
    expect(nl.status).toBe(503)
    expect(nl.headers.get("retry-after")).toBe("600")
    expect(await nl.text()).toContain("onderhoud")
    const de = maintenanceResponse("/de", null, on)!
    expect(await de.text()).toContain("gewartet")
  })

  it("never blocks health probes or static assets", () => {
    for (const p of [
      "/health",
      "/healthz",
      "/api/health",
      "/_next/static/a.js",
    ])
      expect(maintenanceResponse(p, null, on)).toBeNull()
  })

  it("admin bypass uses the last forwarded entry only", () => {
    const env = { ...on, MAINTENANCE_BYPASS_IPS: "9.9.9.9, 8.8.8.8" }
    expect(maintenanceResponse("/nl", "1.1.1.1, 9.9.9.9", env)).toBeNull()
    // a spoofed first entry does not bypass
    expect(maintenanceResponse("/nl", "9.9.9.9, 1.1.1.1", env)?.status).toBe(
      503
    )
    expect(maintenanceResponse("/nl", null, env)?.status).toBe(503)
  })
})
