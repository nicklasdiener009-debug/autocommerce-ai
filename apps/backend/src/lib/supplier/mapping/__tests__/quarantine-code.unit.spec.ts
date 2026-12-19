import { CHUNK, quarantineCode } from "../sync"

describe("quarantineCode", () => {
  it.each([
    ["missing_field", "missing_required"],
    ["invalid_sku", "invalid_identifier"],
    ["duplicate_handle", "duplicate_external_id"],
    ["duplicate_sku", "duplicate_sku"],
    ["invalid_image", "image_not_allowed"],
    ["invalid_currency", "invalid_currency"],
    ["invalid_price", "invalid_amount"],
    ["invalid_stock", "invalid_quantity"],
  ])("%s -> %s", (from, to) => {
    expect(quarantineCode(from)).toBe(to)
  })
  it("unknown and prototype keys fall back to schema_invalid, never throw", () => {
    for (const c of [
      "nope",
      "",
      "constructor",
      "__proto__",
      "toString",
      "hasOwnProperty",
    ])
      expect(quarantineCode(c)).toBe("schema_invalid")
  })
  it("chunks stay below the catalogue file limits", () => {
    expect(CHUNK.products).toBeLessThanOrEqual(1000)
    expect(CHUNK.variants).toBeLessThanOrEqual(5000)
    expect(CHUNK.bytes).toBeLessThanOrEqual(5 * 1024 * 1024)
  })
})
