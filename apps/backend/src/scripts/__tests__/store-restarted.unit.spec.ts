import { markStoresRestarted, parseStoreIds } from "../store-restarted"

const fake = (rows: { id: string; restart_required: boolean }[]) => {
  const marked: string[] = []
  return {
    marked,
    listStores: async () => rows,
    markRestarted: async (id: string) => {
      marked.push(id)
    },
  }
}

describe("store-restarted script", () => {
  it("clears only stores that need it", async () => {
    const p = fake([
      { id: "acstore_a", restart_required: true },
      { id: "acstore_b", restart_required: false },
    ])
    expect(await markStoresRestarted(p, null)).toEqual({
      cleared: ["acstore_a"],
      unknown: [],
    })
    expect(p.marked).toEqual(["acstore_a"])
  })

  it("limits to STORE_IDS and reports unknown ids", async () => {
    const p = fake([
      { id: "acstore_a", restart_required: true },
      { id: "acstore_b", restart_required: true },
    ])
    expect(
      await markStoresRestarted(p, parseStoreIds(" acstore_b, acstore_x ,"))
    ).toEqual({ cleared: ["acstore_b"], unknown: ["acstore_x"] })
    expect(p.marked).toEqual(["acstore_b"])
  })

  it("parses an empty list as all stores", () => {
    expect(parseStoreIds(undefined)).toBeNull()
    expect(parseStoreIds(" , ")).toBeNull()
  })
})
