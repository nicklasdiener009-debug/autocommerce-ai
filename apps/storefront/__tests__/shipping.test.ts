import { describe, expect, it } from "vitest"
import { pickShippingOption } from "@/lib/shipping"

describe("pickShippingOption", () => {
  it("returns null for no options", () => {
    expect(pickShippingOption([])).toBeNull()
  })
  it("picks the cheapest option whatever the list order", () => {
    const a = { id: "so_b", name: "Express", amount: 9.9 }
    const b = { id: "so_a", name: "Standard", amount: 4.9 }
    expect(pickShippingOption([a, b])?.id).toBe("so_a")
    expect(pickShippingOption([b, a])?.id).toBe("so_a")
  })
  it("treats a free option as cheapest and breaks ties by id", () => {
    const o = [
      { id: "so_2", name: "x", amount: 0 },
      { id: "so_1", name: "y", amount: 0 },
      { id: "so_0", name: "z", amount: 1 },
    ]
    expect(pickShippingOption(o)?.id).toBe("so_1")
  })
  it("ranks unreadable amounts last, then by id", () => {
    const o = [
      { id: "so_1", name: "x", amount: null },
      { id: "so_2", name: "y", amount: 5 },
      { id: "so_0", name: "z" },
    ]
    expect(pickShippingOption(o)?.id).toBe("so_2")
    expect(pickShippingOption(o.slice(0, 1).concat(o.slice(2)))?.id).toBe(
      "so_0"
    )
  })
})
