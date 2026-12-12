import type { FetchLike } from "../ac-api"
import {
  capabilityFromStatus,
  checkCapability,
  firstRowList,
  probeRequest,
  WAVE2_AREAS,
  wave2Area,
} from "../ac-capability"

const fetchWith =
  (status: number, body: unknown = {}, type = "application/json"): FetchLike =>
  async () => ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => type },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  })
const now = () => new Date("2026-12-11T12:00:00.000Z")

describe("capability check", () => {
  it("404 is not available yet; other backend answers prove the route exists", () => {
    expect(capabilityFromStatus(404)).toBe("unavailable")
    for (const s of [200, 201, 400, 401, 403, 409, 423])
      expect(capabilityFromStatus(s)).toBe("available")
    for (const s of [0, 500, 502, 503])
      expect(capabilityFromStatus(s)).toBe("error")
  })

  it("covers the six wave 2 areas with admin read routes", () => {
    expect(WAVE2_AREAS.map((a) => a.key).sort()).toEqual([
      "commerce-ceo",
      "marketing",
      "order-ops",
      "post-purchase",
      "pricing",
      "stores",
    ])
    // The stores area reads the store registry (/admin/ac/store-registry;
    // /admin/ac/stores is PROMPT-007 store launch, INT-W2-B).
    const area = (k: string) => (k === "stores" ? "store-registry" : k)
    for (const a of WAVE2_AREAS)
      expect(a.probe.startsWith(`/admin/ac/${area(a.key)}`)).toBe(true)
    expect(wave2Area("pricing")?.probe).toBe("/admin/ac/pricing/proposals")
    expect(wave2Area("nope")).toBeUndefined()
  })

  it("probes with GET, a small page and the store scope in the query", () => {
    const pricing = wave2Area("pricing")!
    expect(probeRequest(pricing, "sc_1")).toEqual({
      method: "GET",
      path: "/admin/ac/pricing/proposals",
      query: { limit: 20, store_id: "sc_1" },
    })
    expect(probeRequest(pricing)).toEqual({
      method: "GET",
      path: "/admin/ac/pricing/proposals",
      query: { limit: 20 },
    })
    expect(probeRequest(wave2Area("stores")!, "sc_1").query).toEqual({
      limit: 20,
    })
  })

  it("before merge: HTML 404 gives unavailable", async () => {
    const r = await checkCapability(
      probeRequest(wave2Area("order-ops")!, "sc_1"),
      { fetch: fetchWith(404, "Cannot GET", "text/html"), base: "", now }
    )
    expect(r).toEqual({
      capability: "unavailable",
      status: 404,
      code: "http_404",
      checked_at: "2026-12-11T12:00:00.000Z",
    })
  })

  it("after merge: data is kept; a 400 still counts as available", async () => {
    const ok = await checkCapability(
      probeRequest(wave2Area("pricing")!, "sc_1"),
      { fetch: fetchWith(200, { proposals: [{ id: "p1" }] }), base: "", now }
    )
    expect(ok).toEqual({
      capability: "available",
      status: 200,
      data: { proposals: [{ id: "p1" }] },
      checked_at: "2026-12-11T12:00:00.000Z",
    })
    const scope = await checkCapability(probeRequest(wave2Area("pricing")!), {
      fetch: fetchWith(400, { code: "invalid_request", message: "store_id" }),
      base: "",
      now,
    })
    expect(scope).toMatchObject({
      capability: "available",
      status: 400,
      code: "invalid_request",
    })
  })

  it("network failure and 5xx are errors, not 'available'", async () => {
    const down: FetchLike = async () => {
      throw new Error("down")
    }
    expect(
      (
        await checkCapability(probeRequest(wave2Area("pricing")!), {
          fetch: down,
          base: "",
        })
      ).capability
    ).toBe("error")
    expect(
      (
        await checkCapability(probeRequest(wave2Area("pricing")!), {
          fetch: fetchWith(503, {}),
          base: "",
        })
      ).capability
    ).toBe("error")
  })

  it("firstRowList takes the first list of objects with scalar columns only", () => {
    const t = firstRowList({
      count: 2,
      meta: { a: 1 },
      tags: ["x"],
      proposals: [
        {
          id: "p1",
          amount_minor: 100,
          live: false,
          nested: { a: 1 },
          note: null,
        },
        { id: "p2", extra: "y" },
      ],
    })
    expect(t).toEqual({
      key: "proposals",
      columns: ["id", "amount_minor", "live", "note", "extra"],
      rows: [
        { id: "p1", amount_minor: "100", live: "false", note: "", extra: "" },
        { id: "p2", amount_minor: "", live: "", note: "", extra: "y" },
      ],
    })
    expect(firstRowList({ a: [1, 2] })).toBeUndefined()
    expect(firstRowList([{ a: 1 }])).toBeUndefined()
    expect(firstRowList(null)).toBeUndefined()
    expect(firstRowList({ rows: [{ a: 1, b: 2, c: 3 }] }, 2)?.columns).toEqual([
      "a",
      "b",
    ])
    expect(firstRowList({ rows: [{ a: { x: 1 } }, { a: "s" }] })?.rows).toEqual(
      [{ a: "" }, { a: "s" }]
    )
  })
})
