import { runImageBackfill, type BackfillProduct } from "../backfill"

const P = "/static/mirror"
function ports(products: BackfillProduct[], mirror: (u: string[]) => string[]) {
  const updates: Record<string, string[]> = {}
  return {
    updates,
    ports: {
      page: async (after: string | null, limit: number) =>
        products.filter((p) => !after || p.id > after).slice(0, limit),
      mirror: async (u: string[]) => mirror(u),
      update: async (id: string, _t: string, images: string[]) => {
        updates[id] = images
      },
    },
  }
}
const prod = (id: string, ...urls: string[]): BackfillProduct => ({
  id,
  title: id,
  images: urls.map((url) => ({ url })),
})

describe("runImageBackfill", () => {
  it("dry run (default) counts and writes nothing", async () => {
    const { ports: p, updates } = ports(
      [prod("a", "https://sup.example/1.jpg"), prod("b", `${P}/x-480.webp`)],
      (u) => u.map((x) => `${P}/m-${x.length}.webp`)
    )
    const r = await runImageBackfill(p, { prefix: P, apply: false })
    expect(r).toMatchObject({
      dry_run: true,
      scanned: 2,
      to_mirror: 1,
      already_mirrored: 1,
      updated: 0,
    })
    expect(updates).toEqual({})
  })

  it("apply mirrors; a failed image is dropped, never the supplier URL; rerun is a no-op", async () => {
    const data = [
      prod("a", "https://sup.example/ok.jpg", "https://sup.example/bad.jpg"),
      prod("b", "https://sup.example/bad2.jpg"),
    ]
    const { ports: p, updates } = ports(data, (u) =>
      u[0].includes("bad") ? [] : [`${P}/ok.webp`]
    )
    const r = await runImageBackfill(p, { prefix: P, apply: true })
    expect(updates).toEqual({ a: [`${P}/ok.webp`], b: [] })
    expect(r).toMatchObject({ updated: 2, emptied: 1, failed_images: 2 })
    expect(JSON.stringify(updates)).not.toContain("sup.example")
    // second run over the written state changes nothing
    const after = data.map((d) => prod(d.id, ...updates[d.id]))
    const { ports: p2, updates: u2 } = ports(after, () => [])
    const r2 = await runImageBackfill(p2, { prefix: P, apply: true })
    expect(r2).toMatchObject({ to_mirror: 0, updated: 0 })
    expect(u2).toEqual({})
  })

  it("an exception on one product is counted and the run continues", async () => {
    const data = [prod("a", "https://s/1.jpg"), prod("b", "https://s/2.jpg")]
    const { ports: p, updates } = ports(data, (u) => {
      if (u[0].endsWith("1.jpg")) throw new Error("boom")
      return [`${P}/b.webp`]
    })
    const r = await runImageBackfill(p, { prefix: P, apply: true })
    expect(r).toMatchObject({ errors: 1, updated: 1 })
    expect(updates).toEqual({ b: [`${P}/b.webp`] })
  })
})
