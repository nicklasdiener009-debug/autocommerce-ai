import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

/** B172-04: the Suspense fallback reserves height, so the footer does not jump (CLS 0.39 before). */
describe("loading fallback reserves height", () => {
  const css = readFileSync(
    join(__dirname, "../components/StatusMessage.module.css"),
    "utf8"
  )
  it("has a min-height of at least 60svh", () => {
    const block = /\.loading\s*\{([^}]*)\}/.exec(css)?.[1] ?? ""
    const m = /min-height:\s*(\d+)svh/.exec(block)
    expect(m).not.toBeNull()
    expect(Number(m![1])).toBeGreaterThanOrEqual(60)
  })
})
