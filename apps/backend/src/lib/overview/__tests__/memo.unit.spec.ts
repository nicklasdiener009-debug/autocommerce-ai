import { ttlMemo } from "../memo"

describe("ttlMemo", () => {
  it("reuses a value inside the TTL and reloads after it expires", async () => {
    let t = 1000
    const m = ttlMemo<number>(60_000, () => t)
    let n = 0
    const load = async () => ++n
    expect(await m.get("a", load)).toBe(1)
    t += 59_999
    expect(await m.get("a", load)).toBe(1)
    t += 1
    expect(await m.get("a", load)).toBe(2)
  })
  it("keeps keys apart and does not cache failures", async () => {
    const m = ttlMemo<string>(60_000, () => 0)
    let fail = true
    await expect(
      m.get("a", async () => {
        throw new Error("x")
      })
    ).rejects.toThrow()
    await Promise.resolve()
    expect(await m.get("a", async () => (fail ? "ok" : "no"))).toBe("ok")
    expect(await m.get("b", async () => "b")).toBe("b")
  })
})
