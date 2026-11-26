// Foundation smoke test: proves the backend test runner works. No product logic.
describe("backend foundation", () => {
  it("runs unit tests with the Medusa Jest setup", () => {
    expect(process.env.TEST_TYPE).toBe("unit")
  })
})
