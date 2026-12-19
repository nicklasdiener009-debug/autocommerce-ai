import { errorContractProblems as problems } from "../../../../integration-tests/http/helpers/error-contract"

/** B169-06: the leak scanner used by integration-tests/http/error-contract.spec.ts finds what it should. */
describe("errorContractProblems", () => {
  it("accepts our shape and Medusa's, and the two framework answers", () => {
    expect(
      problems("a", { status: 400, data: { code: "x", message: "m" } })
    ).toEqual([])
    expect(
      problems("a", { status: 404, data: { type: "not_found", message: "m" } })
    ).toEqual([])
    expect(
      problems("a", { status: 401, data: { message: "Unauthorized" } })
    ).toEqual([])
    expect(problems("a", { status: 404, data: "Cannot GET /x" })).toEqual([])
    expect(problems("a", { status: 200, data: { ok: true } })).toEqual([])
  })
  it("flags leaks, missing code and non-JSON bodies", () => {
    expect(
      problems("a", {
        status: 500,
        data: { code: "x", message: "at f (/home/u/src/a.ts:3:4)" },
      }).length
    ).toBeGreaterThanOrEqual(2)
    expect(
      problems("a", {
        status: 400,
        data: { type: "t", message: 'relation "cart" does not exist' },
      })
    ).toHaveLength(1)
    expect(problems("a", { status: 400, data: { message: "m" } })).toHaveLength(
      1
    )
    expect(problems("a", { status: 400, data: "<html>" })).toHaveLength(1)
    expect(problems("a", { status: 200, data: { stack: "x" } })).toHaveLength(1)
  })
})
