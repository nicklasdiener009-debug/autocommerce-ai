import { parseCliArgs } from "../../../../scripts/supplier-sync"

describe("supplier:sync CLI arguments", () => {
  it("parses a sync with plain-word options", () => {
    expect(
      parseCliArgs([
        "acme-test",
        "full_import",
        "file=feed.json",
        "confirm-updates",
        "report-out=r.json",
      ])
    ).toEqual({
      cmd: "sync",
      supplier_id: "acme-test",
      kind: "full_import",
      file: "feed.json",
      confirm_updates: true,
      report_out: "r.json",
    })
    expect(
      parseCliArgs(["acme-test", "recovery", "domain=stock"])
    ).toMatchObject({ kind: "recovery", domain: "stock" })
  })
  it("parses the research export", () => {
    expect(
      parseCliArgs(["research-export", "supplier=acme-test", "out=x.json"])
    ).toEqual({ cmd: "export", supplier_id: "acme-test", out: "x.json" })
  })
  it.each([
    [[]],
    [["Bad_ID", "full_import"]],
    [["acme-test", "delete_all"]],
    [["acme-test", "stock_only", "--force"]],
    [["acme-test", "stock_only", "domain=orders"]],
    [["research-export"]],
    [["research-export", "out=x", "supplier=../x"]],
    [["research-export", "out=x", "extra"]],
  ])("rejects %j", (args) => {
    expect(() => parseCliArgs(args as string[])).toThrow()
  })
})
