import { CommerceCeoError } from "../../../lib/commerce-ceo/errors"
import { COMMERCE_CEO_CYCLE_WORKFLOW, asCeoError } from "../workflow"

describe("operating cycle workflow error mapping", () => {
  it("is registered under its stable name", () => {
    expect(COMMERCE_CEO_CYCLE_WORKFLOW).toBe("commerce-ceo-operating-cycle")
  })

  it("rebuilds coded refusals the engine rethrows without their class", () => {
    const original = new CommerceCeoError("cycle_running", 409, "busy")
    expect(asCeoError(original)).toBe(original)
    const rebuilt = asCeoError({
      code: "cycle_running",
      status: 409,
      message: "busy",
    })
    expect(rebuilt).toBeInstanceOf(CommerceCeoError)
    expect(rebuilt).toMatchObject({
      code: "cycle_running",
      status: 409,
      message: "busy",
    })
    expect(asCeoError({ code: "forbidden", status: 403 })).toMatchObject({
      message: "forbidden",
    })
  })

  it("passes anything else through unchanged", () => {
    for (const e of [
      new Error("x"),
      { code: "Bad Code", status: 409 },
      { code: "x", status: 500 },
      null,
      "odd",
    ]) {
      expect(asCeoError(e)).toBe(e)
    }
  })
})
