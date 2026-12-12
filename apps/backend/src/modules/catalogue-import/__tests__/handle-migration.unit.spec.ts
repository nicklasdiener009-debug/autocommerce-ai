import {
  isLegacyHandle,
  migrateHandlesDown,
  migrateHandlesUp,
  resolveOldHandle,
  type HandlePorts,
  type MigratableProduct,
  type Redirect,
} from "../lib/handle-migration"

function memoryPorts(products: MigratableProduct[]) {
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
      redirects.push({ id: `phr_${++n}`, ...r })
    },
    listRedirects: async () => [...redirects],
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
})
