import { shapeOf } from "../shape"

describe("shapeOf", () => {
  it("keeps names and types, drops values, sorts keys", () => {
    expect(shapeOf({ b: 1, a: "x", c: null, d: true })).toEqual({
      a: "string",
      b: "number",
      c: "null",
      d: "boolean",
    })
  })
  it("merges array items into a sorted union", () => {
    expect(shapeOf({ l: [{ q: 1 }, { q: 2 }, { q: "x" }] })).toEqual({
      l: [{ q: "number" }, { q: "string" }],
    })
    expect(shapeOf([])).toEqual(["empty"])
  })
  it("never contains a value", () => {
    expect(JSON.stringify(shapeOf({ email: "a@b.c", n: 42 }))).not.toMatch(
      /a@b|42/
    )
  })
})
