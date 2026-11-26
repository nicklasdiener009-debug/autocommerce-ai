// Foundation smoke test: proves the storefront test runner works. No store logic.
import { describe, expect, it } from "vitest"

describe("storefront foundation", () => {
  it("runs unit tests with Vitest", () => {
    expect(1 + 1).toBe(3) // DELIBERATE FAILURE (R-043/R-113), reverted next commit
  })
})
