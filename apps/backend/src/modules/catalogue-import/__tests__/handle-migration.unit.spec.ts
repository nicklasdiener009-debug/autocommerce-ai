import {
  isLegacyHandle,
  migrateHandlesDown,
  migrateHandlesUp,
  resolveOldHandle,
  setRedirectServing,
  type HandlePorts,
  type MigratableProduct,
  type Redirect,
} from "../lib/handle-migration"

function memoryPorts(
  products: MigratableProduct[],
  channels: Record<string, string[]> = {}
) {
  const redirects: Redirect[] = []
  let n = 0
  const ports: HandlePorts & { fail?: string } = {
    listProducts: async (skip, take) =>
      [...products]
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(skip, skip + take)
        .map((p) => ({ ...p })),
    productHandle: async (id) =>
      products.find((p) => p.id === id)?.handle ?? null,
    handleTaken: async (h) =>
      products.some((p) => p.handle === h) ||
      redirects.some((r) => r.old_handle === h),
    updateHandle: async (id, h) => {
      if (ports.fail === id) throw new Error("crash")
      products.find((p) => p.id === id)!.handle = h
    },
    findRedirect: async (h) =>
      redirects.find((r) => r.old_handle === h) ?? null,
    createRedirect: async (r) => {
      redirects.push({ id: `phr_${++n}`, serve: false, ...r })
    },
    listRedirects: async () => [...redirects],
    productChannels: async (id) => channels[id] ?? [],
    setServe: async (id, serve) => {
      redirects.find((r) => r.id === id)!.serve = serve
    },
    deleteRedirect: async (id) => {
      redirects.splice(
        redirects.findIndex((r) => r.id === id),
        1
      )
    },
  }
  return { ports, redirects }
}

const products = (): MigratableProduct[] => [
  {
    id: "p1",
    handle: "imp-acme-feed-sup-77",
    external_id: "acme-feed:SUP-77",
    title: "Becher weiß",
  },
  {
    id: "p2",
    handle: "own-feed-handle",
    external_id: "acme-feed:SUP-78",
    title: "Teller",
  },
  { id: "p3", handle: "demo-mug", external_id: null, title: "Mug" },
  {
    id: "p4",
    handle: "imp-sup-9-p-1",
    external_id: "sup-9:P_1",
    title: "Tasse",
  },
]

let k = 0
const make = (t: string) =>
  `${t.toLowerCase().split(" ")[0]}-${String(++k).padStart(8, "0")}`

describe("import handle migration (B127-07)", () => {
  beforeEach(() => (k = 0))

  it("recognises only the legacy default of its own external id", () => {
    expect(isLegacyHandle("imp-acme-feed-sup-77", "acme-feed:SUP-77")).toBe(
      true
    )
    expect(isLegacyHandle("imp-acme-feed-sup-77", "other:SUP-77")).toBe(false)
    expect(isLegacyHandle("imp-acme-feed-sup-77", null)).toBe(false)
    expect(isLegacyHandle("own-feed-handle", "acme-feed:SUP-78")).toBe(false)
  })

  it("up replaces legacy handles, keeps redirects, leaves others; second run is a no-op", async () => {
    const list = products()
    const { ports, redirects } = memoryPorts(list)
    expect(await migrateHandlesUp(ports, { make, page: 2 })).toEqual({
      migrated: 2,
      skipped: 2,
      failed: 0,
    })
    expect(list.map((p) => p.handle)).toEqual([
      "becher-00000001",
      "own-feed-handle",
      "demo-mug",
      "tasse-00000002",
    ])
    for (const p of list) expect(p.handle).not.toMatch(/sup-77|sup-9|acme/)
    expect(redirects.map((r) => [r.old_handle, r.new_handle])).toEqual([
      ["imp-acme-feed-sup-77", "becher-00000001"],
      ["imp-sup-9-p-1", "tasse-00000002"],
    ])
    expect(await migrateHandlesUp(ports, { make })).toEqual({
      migrated: 0,
      skipped: 4,
      failed: 0,
    })
    expect(redirects).toHaveLength(2)
    // IR-W2-122 M1: redirects are written dark; nothing is served until a store opts in.
    expect(redirects.every((r) => r.serve === false)).toBe(true)
    expect(await resolveOldHandle(ports, "imp-acme-feed-sup-77")).toBeNull()
    redirects[0].serve = true
    expect(await resolveOldHandle(ports, "imp-acme-feed-sup-77")).toBe(
      "becher-00000001"
    )
    expect(await resolveOldHandle(ports, "imp-nope")).toBeNull()
  })

  it("dry run counts and writes nothing", async () => {
    const list = products()
    const { ports, redirects } = memoryPorts(list)
    expect(await migrateHandlesUp(ports, { make, dry: true })).toEqual({
      migrated: 2,
      skipped: 2,
      failed: 0,
    })
    expect(list[0].handle).toBe("imp-acme-feed-sup-77")
    expect(redirects).toHaveLength(0)
  })

  it("a crash between redirect and handle update is finished with the same new handle", async () => {
    const list = products()
    const { ports, redirects } = memoryPorts(list)
    ports.fail = "p1"
    expect((await migrateHandlesUp(ports, { make })).failed).toBe(1)
    expect(list[0].handle).toBe("imp-acme-feed-sup-77")
    const planned = redirects[0].new_handle
    ports.fail = undefined
    expect((await migrateHandlesUp(ports, { make })).migrated).toBe(1)
    expect(list[0].handle).toBe(planned)
    expect(redirects).toHaveLength(2)
  })

  it("never picks a handle that is taken", async () => {
    const list = products()
    list.push({
      id: "p9",
      handle: "becher-00000001",
      external_id: null,
      title: "x",
    })
    const { ports } = memoryPorts(list)
    await migrateHandlesUp(ports, { make })
    expect(list[0].handle).toBe("becher-00000002")
  })

  it("down restores old handles, skips renamed products, and is idempotent", async () => {
    const list = products()
    const { ports, redirects } = memoryPorts(list)
    await migrateHandlesUp(ports, { make })
    list[3].handle = "renamed-by-admin"
    expect(await migrateHandlesDown(ports)).toEqual({
      migrated: 1,
      skipped: 1,
      failed: 0,
    })
    expect(list[0].handle).toBe("imp-acme-feed-sup-77")
    expect(list[3].handle).toBe("renamed-by-admin")
    expect(redirects.map((r) => r.old_handle)).toEqual(["imp-sup-9-p-1"])
    expect(await migrateHandlesDown(ports)).toEqual({
      migrated: 0,
      skipped: 1,
      failed: 0,
    })
  })

  it("serving is opt-in per store channel, can be turned off, and dry writes nothing (IR-W2-122 M1)", async () => {
    const list = products()
    const { ports, redirects } = memoryPorts(list, {
      p1: ["sc_nl"],
      p4: ["sc_de"],
    })
    await migrateHandlesUp(ports, { make })
    expect(
      await setRedirectServing(ports, {
        channels: ["sc_nl"],
        serve: true,
        dry: true,
      })
    ).toEqual({ migrated: 1, skipped: 1, failed: 0 })
    expect(redirects.map((r) => r.serve)).toEqual([false, false])
    expect(
      await setRedirectServing(ports, { channels: ["sc_nl"], serve: true })
    ).toEqual({ migrated: 1, skipped: 1, failed: 0 })
    expect(redirects.map((r) => r.serve)).toEqual([true, false])
    expect(await resolveOldHandle(ports, "imp-sup-9-p-1")).toBeNull()
    await setRedirectServing(ports, { channels: ["sc_nl"], serve: false })
    expect(redirects.map((r) => r.serve)).toEqual([false, false])
    await expect(
      setRedirectServing(ports, { channels: [], serve: true })
    ).rejects.toThrow(/channel/)
  })

  it("reports each failed product with a code (IR-W2-122 L3)", async () => {
    const list = products()
    const { ports } = memoryPorts(list)
    ports.fail = "p1"
    const errors: [string, string][] = []
    const onError = (id: string, code: string) => errors.push([id, code])
    expect((await migrateHandlesUp(ports, { make, onError })).failed).toBe(1)
    expect(errors).toEqual([["p1", "Error"]])
    ports.fail = undefined
    await migrateHandlesUp(ports, { make })
    ports.fail = "p4"
    errors.length = 0
    expect((await migrateHandlesDown(ports, { onError })).failed).toBe(1)
    expect(errors).toEqual([["p4", "Error"]])
  })
})
