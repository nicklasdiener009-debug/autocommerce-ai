import { readFileSync } from "fs"
import { join } from "path"

/** D-017: never enable the Medusa Enterprise Edition modules (audit, rbac, auth-oidc). */
describe("licence guard (D-017)", () => {
  const config = readFileSync(join(__dirname, "../../medusa-config.ts"), "utf8")
  const code = config
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n")

  it.each(["audit", "rbac", "auth-oidc"])(
    "medusa-config does not resolve the EE module %s",
    (name) => {
      expect(code).not.toMatch(new RegExp(`@medusajs/(medusa/)?${name}\\b`))
    }
  )

  it("does not set a Medusa licence key or enable the EE feature flags", () => {
    expect(code).not.toMatch(/licen[cs]e[_-]?key/i)
    expect(code).not.toMatch(/featureFlags[^\n]*(rbac|audit|oidc)/i)
  })
})
