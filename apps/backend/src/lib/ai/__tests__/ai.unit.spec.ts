import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { z } from "@medusajs/framework/zod"
import {
  AiError,
  DisabledProvider,
  FixtureProvider,
  assertBudget,
  assertNoCustomerData,
  generateGuarded,
  providerFromEnv,
  type AiProvider,
} from ".."

/** AI abstraction (product-lifecycle.md section 6): disabled by default, guarded, never imported in v1. */

const schema = z.strictObject({ title: z.string().max(80) })
const req = (
  inputs: Record<string, unknown> = { title: "Mok", gtin: "4006381333931" }
) => ({
  task: "title",
  schema,
  inputs,
})
const code = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === "function" ? p() : p)
  } catch (e) {
    return (e as AiError).code
  }
  return "no_error"
}

describe("AI providers and configuration", () => {
  it("is disabled by default", async () => {
    const p = providerFromEnv({})
    expect(p).toBeInstanceOf(DisabledProvider)
    expect(await code(p.generate(req()))).toBe("ai_disabled")
    expect(providerFromEnv({ AI_PROVIDER: "  " }).id).toBe("disabled")
  })
  it("accepts `fixture` only in tests; anything else is a configuration error", async () => {
    expect(
      providerFromEnv({ AI_PROVIDER: "fixture", NODE_ENV: "test" }).id
    ).toBe("fixture")
    expect(
      await code(() =>
        providerFromEnv({ AI_PROVIDER: "fixture", NODE_ENV: "production" })
      )
    ).toBe("ai_config_invalid")
    expect(
      await code(() =>
        providerFromEnv({ AI_PROVIDER: "openai", NODE_ENV: "test" })
      )
    ).toBe("ai_config_invalid")
  })
  it("refuses a provider with a cost while the budget is 0", async () => {
    const paid: AiProvider = {
      id: "paid",
      cost_eur: 0.01,
      generate: async () => ({}) as any,
    }
    expect(await code(() => assertBudget(paid, {}))).toBe("ai_budget_exceeded")
    expect(await code(() => assertBudget(paid, { AI_BUDGET_EUR: "0" }))).toBe(
      "ai_budget_exceeded"
    )
    expect(await code(() => assertBudget(paid, { AI_BUDGET_EUR: "5" }))).toBe(
      "no_error"
    )
    expect(await code(() => assertBudget(paid, { AI_BUDGET_EUR: "-1" }))).toBe(
      "ai_config_invalid"
    )
    expect(await code(() => assertBudget(new DisabledProvider(), {}))).toBe(
      "no_error"
    )
    expect(await code(generateGuarded(paid, req(), {}))).toBe(
      "ai_budget_exceeded"
    )
  })
})

describe("guards", () => {
  it.each([
    [{ email: "x" }],
    [{ Customer_Name: "x" }],
    [{ product: { shipping_address: {} } }],
    [{ list: [{ phone: "1" }] }],
    [{ "order-id": "1" }],
    [{ note: "contact a.person@example.com" }],
    [{ note: "see order_01ABCDEFGHJK" }],
  ])("rejects customer data %j", async (inputs) => {
    expect(await code(() => assertNoCustomerData(inputs))).toBe(
      "ai_customer_data"
    )
    expect(
      await code(
        generateGuarded(
          new FixtureProvider({ title: { title: "x" } }),
          req(inputs)
        )
      )
    ).toBe("ai_customer_data")
  })
  it("rejects deep nesting and accepts plain product data", async () => {
    let deep: any = {}
    for (let i = 0; i < 25; i++) deep = { x: deep }
    expect(await code(() => assertNoCustomerData(deep))).toBe(
      "ai_customer_data"
    )
    expect(
      await code(() =>
        assertNoCustomerData({
          title: "Mok",
          attributes: [{ key: "colour", value: "red" }],
        })
      )
    ).toBe("no_error")
  })
  it("validates the output against the request schema and labels it ai_suggested", async () => {
    const ok = await generateGuarded(
      new FixtureProvider({ title: { title: "Mok 300 ml" } }),
      req()
    )
    expect(ok).toEqual({
      output: { title: "Mok 300 ml" },
      model: "fixture",
      provider: "fixture",
      evidence: "ai_suggested",
    })
    expect(
      await code(
        generateGuarded(new FixtureProvider({ title: { title: 1 } }), req())
      )
    ).toBe("ai_output_invalid")
    expect(await code(generateGuarded(new FixtureProvider({}), req()))).toBe(
      "ai_fixture_missing"
    )
  })
})

describe("import boundary (section 6)", () => {
  const SRC = join(__dirname, "../../..")
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = join(dir, f)
      return statSync(p).isDirectory()
        ? files(p)
        : /\.(ts|tsx|js)$/.test(f)
          ? [p]
          : []
    })
  }
  it("no file outside src/lib/ai imports it in v1 (research scoring and core commerce included)", () => {
    const offenders = files(SRC)
      .filter((p) => !relative(SRC, p).startsWith(join("lib", "ai")))
      .filter((p) =>
        /from\s+["'][^"']*lib\/ai(\/|["'])|require\(["'][^"']*lib\/ai/.test(
          readFileSync(p, "utf8")
        )
      )
      .map((p) => relative(SRC, p))
    expect(offenders).toEqual([])
  })
})
