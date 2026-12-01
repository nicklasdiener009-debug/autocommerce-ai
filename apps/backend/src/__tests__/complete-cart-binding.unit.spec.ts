/**
 * R-032 (PROMPT-004 AG-004-02): the last binding check right before Medusa
 * creates an order (checkout-hardening.md section 1.3). The hook is captured
 * from completeCartWorkflow.hooks.validate; verifyBinding is controlled, the
 * attention flag and event use the real flagAttention with fakes.
 */

jest.mock("@medusajs/medusa/core-flows", () => ({
  completeCartWorkflow: {
    hooks: {
      validate: (fn: any) => {
        ;(globalThis as any).__acCartBindingHook = fn
      },
    },
  },
}))

const verifyBinding = jest.fn()
jest.mock("../lib/checkout/cart-binding", () => ({
  ...jest.requireActual("../lib/checkout/cart-binding"),
  verifyBinding: (...a: unknown[]) => verifyBinding(...a),
}))

import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import { ORDER_ACCESS_MODULE } from "../modules/order-access"

// Imports are hoisted above the mocks' variables, so load the hook here.
require("../workflows/hooks/complete-cart-binding")
const hooks: { validate?: (input: any, ctx: any) => Promise<void> } = {
  validate: (globalThis as any).__acCartBindingHook,
}

const PROVIDER = "pp_stripe-checkout_stripe-checkout"

function setup(
  opts: {
    order?: boolean
    sessions?: any[]
    eventBus?: "ok" | "missing"
    markAttention?: boolean
  } = {}
) {
  const logs: string[] = []
  const emitted: any[] = []
  const marked: any[] = []
  const query = {
    graph: async (c: any) => {
      if (c.entity === "order_cart") {
        return { data: opts.order ? [{ order_id: "order_1" }] : [] }
      }
      return {
        data: [
          { payment_collection: { payment_sessions: opts.sessions ?? [] } },
        ],
      }
    },
  }
  const orderAccess = {
    markAttention: async (cartId: string, reason: string) => {
      marked.push({ cartId, reason })
      return opts.markAttention ?? true
    },
  }
  const eventBus = { emit: async (e: any) => emitted.push(e) }
  const registry: Record<string, unknown> = {
    [ContainerRegistrationKeys.QUERY]: query,
    [ContainerRegistrationKeys.LOGGER]: {
      warn: (m: string) => logs.push(m),
      error: (m: string) => logs.push(m),
      info: () => {},
    },
    [ORDER_ACCESS_MODULE]: orderAccess,
    [Modules.EVENT_BUS]: eventBus,
  }
  const container = {
    resolve: (k: string) => {
      if (k === Modules.EVENT_BUS && opts.eventBus === "missing") {
        throw new Error("not registered")
      }
      return registry[k]
    },
  }
  const run = (input: any) => hooks.validate!({ input }, { container })
  return { run, logs, emitted, marked, orderAccess, query }
}

describe("complete-cart binding hook", () => {
  beforeEach(() => verifyBinding.mockReset())

  it("is registered on completeCartWorkflow", () => {
    expect(typeof hooks.validate).toBe("function")
  })

  it("ignores input without a cart id", async () => {
    const s = setup()
    await expect(s.run({})).resolves.toBeUndefined()
    await expect(s.run(undefined)).resolves.toBeUndefined()
    expect(verifyBinding).not.toHaveBeenCalled()
  })

  it("does not re-check a retry after the order exists (duplicate completion)", async () => {
    const s = setup({ order: true })
    await expect(s.run({ id: "cart_1" })).resolves.toBeUndefined()
    expect(verifyBinding).not.toHaveBeenCalled()
  })

  it("checks the authorized/captured stripe-checkout session, not the first one", async () => {
    verifyBinding.mockResolvedValue({ ok: true })
    const s = setup({
      sessions: [
        {
          id: "payses_other",
          provider_id: "pp_system_default",
          status: "authorized",
        },
        { id: "payses_old", provider_id: PROVIDER, status: "canceled" },
        { id: "payses_paid", provider_id: PROVIDER, status: "authorized" },
      ],
    })
    await s.run({ id: "cart_1" })
    expect(verifyBinding).toHaveBeenCalledWith(
      s.query,
      s.orderAccess,
      "cart_1",
      "payses_paid"
    )
    expect(s.logs).toEqual([])
  })

  it("falls back to the first stripe-checkout session, or none", async () => {
    verifyBinding.mockResolvedValue({ ok: true })
    const s = setup({
      sessions: [{ id: "payses_1", provider_id: PROVIDER, status: "pending" }],
    })
    await s.run({ id: "cart_1" })
    expect(verifyBinding.mock.calls[0][3]).toBe("payses_1")
    const t = setup({ sessions: [] })
    await t.run({ id: "cart_1" })
    expect(verifyBinding.mock.calls[1][3]).toBeUndefined()
  })

  it("a cart changed after checkout start blocks the order, flags attention and emits once", async () => {
    verifyBinding.mockResolvedValue({ ok: false, reason: "cart_changed" })
    const s = setup({
      sessions: [
        { id: "payses_1", provider_id: PROVIDER, status: "authorized" },
      ],
    })
    const err = await s.run({ id: "cart_1" }).catch((e) => e)
    expect(err).toBeInstanceOf(MedusaError)
    expect(err.type).toBe(MedusaError.Types.NOT_ALLOWED)
    expect(s.logs[0]).toBe(
      "[checkout] payment.binding_mismatch cart_id=cart_1 payment_session_id=payses_1 reason=cart_changed where=completion"
    )
    expect(s.marked).toEqual([{ cartId: "cart_1", reason: "binding_mismatch" }])
    expect(s.emitted).toEqual([
      expect.objectContaining({
        name: "ac.payment.unreconciled",
        data: { cart_id: "cart_1", payment_session_id: "payses_1" },
      }),
    ])
  })

  it("still blocks the order when the event bus is unavailable", async () => {
    verifyBinding.mockResolvedValue({ ok: false, reason: "session_mismatch" })
    const s = setup({ eventBus: "missing", sessions: [] })
    await expect(s.run({ id: "cart_1" })).rejects.toThrow(
      "Cart changed after checkout start"
    )
    expect(s.marked).toHaveLength(1)
    expect(s.emitted).toEqual([])
  })

  it("does not emit again when attention was already flagged", async () => {
    verifyBinding.mockResolvedValue({ ok: false, reason: "cart_changed" })
    const s = setup({ markAttention: false })
    await expect(s.run({ id: "cart_1" })).rejects.toThrow()
    expect(s.emitted).toEqual([])
  })

  it("a cart Medusa cannot find is checked with no session (verifyBinding refuses it)", async () => {
    verifyBinding.mockResolvedValue({ ok: false, reason: "no_record" })
    const s = setup()
    s.query.graph = async (c: any) => ({
      data: c.entity === "order_cart" ? [] : [],
    })
    await expect(s.run({ id: "cart_gone" })).rejects.toThrow(
      "Cart changed after checkout start"
    )
    expect(verifyBinding.mock.calls[0][3]).toBeUndefined()
  })
})
