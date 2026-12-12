import { isBatchPath } from "../store-channels"

describe("variants batch path match (B122-10)", () => {
  it.each([
    ["/admin/products/p1/variants/batch", true],
    ["/admin/products/p1/variants/batch/", true],
    ["/admin/products/p1/variants/BATCH", true],
    ["/Admin/Products/p1/Variants/Batch/", true],
    ["/admin/products/p1/variants/batch?x=1", true],
    ["/admin/products/p1/variants", false],
    ["/admin/products/p1/variants/", false],
    ["/admin/products/batch/variants", false],
    [undefined, false],
  ])("%s -> %s", (url, expected) => {
    expect(isBatchPath(url)).toBe(expected)
  })
})
