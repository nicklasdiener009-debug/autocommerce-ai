import { GRAPH_MAX_ROWS, readAllPages } from "../paginate"

describe("readAllPages", () => {
  const source = (n: number) => Array.from({ length: n }, (_, i) => i)
  const pager = (all: number[]) =>
    jest.fn(async (skip: number, take: number) => all.slice(skip, skip + take))

  it("reads more rows than one page holds", async () => {
    const p = pager(source(1_234))
    expect(await readAllPages(p, 500)).toHaveLength(1_234)
    expect(p).toHaveBeenCalledTimes(3)
  })

  it("an exact multiple of the page size needs one empty page", async () => {
    const p = pager(source(1_000))
    expect(await readAllPages(p, 500)).toHaveLength(1_000)
    expect(p).toHaveBeenCalledTimes(3)
  })

  it("empty source and short page", async () => {
    expect(await readAllPages(pager([]), 500)).toEqual([])
    expect(await readAllPages(pager(source(7)), 500)).toHaveLength(7)
  })

  it("stops above the hard limit instead of looping", async () => {
    await expect(
      readAllPages(async (_s, take) => source(take), 40_000)
    ).rejects.toThrow("graph scan limit")
    expect(GRAPH_MAX_ROWS).toBe(50_000)
  })
})
