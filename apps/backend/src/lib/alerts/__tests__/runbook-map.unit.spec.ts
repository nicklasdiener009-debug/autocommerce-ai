import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runbookFor, runbookKeys } from "../runbook-map"

const repo = join(__dirname, "../../../../../..")

describe("alert runbook map (B179-04)", () => {
  const keys = runbookKeys()
  it("enumerates rules, exception kinds and named launch alerts", () => {
    expect(keys.filter((k) => k.startsWith("rule:")).length).toBeGreaterThanOrEqual(6)
    expect(keys.filter((k) => k.startsWith("exception:")).length).toBeGreaterThanOrEqual(15)
    expect(keys).toEqual(expect.arrayContaining(["named:payment_mismatch", "named:paid_no_order", "named:supplier_cancel"]))
  })
  it.each(keys)("%s has an owner-visible destination and a runbook heading", (key) => {
    const e = runbookFor(key)
    expect(e).toBeDefined()
    expect(e!.destinations.length).toBeGreaterThan(0)
    const doc = readFileSync(join(repo, e!.doc), "utf8")
    const title = key.split(":")[1]
    expect(doc).toMatch(new RegExp(`^## ${title}$`, "m"))
  })
})
