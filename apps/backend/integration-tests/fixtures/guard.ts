import { acEnvironment } from "../../src/lib/ops/governance-port"

/**
 * One gate for every E2E fixture (IR-W2-83 M1): explicit opt-in, the test
 * environment and a non-production process. Fixtures run through `medusa exec`.
 */
export function assertE2eFixtures(name: string) {
  if (
    process.env.AC_E2E_FIXTURES !== "1" ||
    acEnvironment() !== "test" ||
    process.env.NODE_ENV === "production"
  )
    throw new Error(
      `${name} runs only with AC_E2E_FIXTURES=1 and AC_ENVIRONMENT=test outside production`
    )
}
