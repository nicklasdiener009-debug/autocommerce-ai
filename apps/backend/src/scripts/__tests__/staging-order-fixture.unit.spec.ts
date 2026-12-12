import {
  assertStagingFixture,
  parseFixtureInput,
} from "../staging-order-fixture"

const ok = { AC_ENVIRONMENT: "staging", AC_STAGING_FIXTURES: "1" }
const live = "sk_" + "live_" + "abc"

describe("staging order fixture guard", () => {
  it("runs on staging with the opt-in", () => {
    expect(() => assertStagingFixture(ok)).not.toThrow()
  })
  it.each([
    [{ AC_ENVIRONMENT: "production", AC_STAGING_FIXTURES: "1" }],
    [{ AC_ENVIRONMENT: "test", AC_STAGING_FIXTURES: "1" }],
    [{ AC_ENVIRONMENT: "Staging", AC_STAGING_FIXTURES: "1" }],
    [{ AC_STAGING_FIXTURES: "1", NODE_ENV: "production" }],
    [{ AC_ENVIRONMENT: "staging" }],
    [{ AC_ENVIRONMENT: "staging", AC_STAGING_FIXTURES: "true" }],
  ])("refuses %j", (env) => {
    expect(() => assertStagingFixture(env)).toThrow(/runs only/)
  })
  it("refuses a live Stripe key anywhere in the environment", () => {
    expect(() => assertStagingFixture({ ...ok, STRIPE_SECRET_KEY: live })).toThrow(
      /live Stripe/
    )
  })
})

describe("staging order fixture input", () => {
  const base = {
    STORE_ID: "sc_01ABC",
    VARIANT_ID: "variant_01ABC",
    FIXTURE_EMAIL: "a@example.test",
  }
  it("parses with defaults", () => {
    expect(parseFixtureInput(base)).toMatchObject({
      quantity: 1,
      country: "nl",
      unit_minor: 3995,
    })
  })
  it.each([
    [{ FIXTURE_EMAIL: "a@gmail.com" }],
    [{ STORE_ID: "sc 1" }],
    [{ FIXTURE_QTY: "0" }],
    [{ FIXTURE_QTY: "11" }],
    [{ FIXTURE_UNIT_MINOR: "12.5" }],
    [{ FIXTURE_COUNTRY: "nld" }],
  ])("rejects %j", (extra) => {
    expect(() => parseFixtureInput({ ...base, ...extra })).toThrow(/set STORE_ID/)
  })
})
