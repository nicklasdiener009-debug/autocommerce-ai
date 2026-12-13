import { createMedusaContainer } from "@medusajs/framework/utils"
import { provisionStoreWorkflow } from "../provision"

/**
 * B141-04 failure injection: provision-store has no compensation by design
 * (provision.ts doc comment): every step is idempotent, so a run that stopped
 * half way is completed by the same spec again. This drives the workflow on
 * the in-memory engine, throws once at each step, reruns, and checks that the
 * Medusa side and the registry entry exist exactly once and nothing ran after
 * the failing step.
 */

const mockWorld = {
  fail: null as null | "plan" | "ensure" | "entry",
  stores: new Map<string, { id: string; sales_channel_id: string }>(),
  entries: new Map<string, { id: string }>(),
  calls: [] as string[],
}

jest.mock("../logic", () => ({
  previewProvisioning: async (_c: unknown, spec: any) => {
    mockWorld.calls.push("plan")
    if (mockWorld.fail === "plan") throw new Error("plan failed")
    return { spec, plan: { valid: true } }
  },
  assertPlanValid: () => undefined,
  ensureMedusaStore: async (_c: unknown, spec: any) => {
    mockWorld.calls.push("ensure")
    // Looked up before created (store_launch), like the real step.
    let s = mockWorld.stores.get(spec.handle)
    if (!s) {
      s = { id: `store_${spec.handle}`, sales_channel_id: `sc_${spec.handle}` }
      mockWorld.stores.set(spec.handle, s)
    }
    if (mockWorld.fail === "ensure") throw new Error("crash after create")
    return s
  },
  registry: () => ({
    createEntry: async (input: any) => {
      mockWorld.calls.push("entry")
      if (mockWorld.fail === "entry") throw new Error("db down")
      const had = mockWorld.entries.get(input.store_id)
      if (had) return { entry: had, created: false }
      const e = { id: `acsreg_${input.store_id}` }
      mockWorld.entries.set(input.store_id, e)
      return { entry: e, created: true }
    },
  }),
}))

const input = {
  spec: { handle: "shop1" },
  actor: { type: "admin", id: "user_1" },
} as never

beforeEach(() => {
  mockWorld.fail = null
  mockWorld.stores.clear()
  mockWorld.entries.clear()
  mockWorld.calls = []
})

const run = (throwOnError = true) =>
  provisionStoreWorkflow(createMedusaContainer() as never).run({
    input,
    throwOnError,
  })

describe("provision-store failure injection (B141-04)", () => {
  it.each([
    ["plan", ["plan"]],
    ["ensure", ["plan", "ensure"]],
    ["entry", ["plan", "ensure", "entry"]],
  ] as const)(
    "fails at %s: later steps never run, a rerun completes once",
    async (step, ran) => {
      mockWorld.fail = step
      const first = await run(false)
      expect(first.errors.length).toBeGreaterThan(0)
      expect(mockWorld.calls).toEqual(ran)
      expect(mockWorld.entries.size).toBe(0)

      mockWorld.fail = null
      const { result } = await run()
      expect(mockWorld.stores.size).toBe(1)
      expect(mockWorld.entries.size).toBe(1)
      expect((result as any).entry).toMatchObject({ created: true })
    }
  )

  it("a rerun after success changes nothing", async () => {
    await run()
    const { result } = await run()
    expect(mockWorld.stores.size).toBe(1)
    expect(mockWorld.entries.size).toBe(1)
    expect((result as any).entry).toMatchObject({ created: false })
  })
})
