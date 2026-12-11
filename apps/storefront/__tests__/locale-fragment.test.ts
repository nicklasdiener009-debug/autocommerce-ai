import { describe, expect, it } from "vitest"
import { switchLocalePath } from "@/i18n/config"

describe("locale switches with a fragment", () => {
  it.each([
    ["/nl#main", "/de#main"],
    ["/#main", "/de#main"],
    ["/nl/cart?tab=items#summary", "/de/cart?tab=items#summary"],
    ["/nl#section?details", "/de#section?details"],
  ])("preserves the suffix on %s", (source, target) => {
    expect(switchLocalePath(source, "de")).toBe(target)
  })

  it("rejects invalid paths even when an anchor is present", () => {
    expect(switchLocalePath("//other.example/nl#main", "de")).toBeNull()
    expect(switchLocalePath("/nl#main\r\nnext", "de")).toBeNull()
  })
})
