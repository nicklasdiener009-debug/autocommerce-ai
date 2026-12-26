import { verifyOrderLink } from "../../../lib/order-link"
import OrderAccessModuleService, {
  hashAccessToken,
  tokenMatches,
} from "../service"

// B182-01: the real verifier, wrapped so a test can count its calls.
jest.mock("../../../lib/order-link", () => {
  const actual = jest.requireActual("../../../lib/order-link")
  return { ...actual, verifyOrderLink: jest.fn(actual.verifyOrderLink) }
})

/**
 * R-032: order-access service logic without a database. The generated
 * MedusaService CRUD methods are replaced by an in-memory fake, so these
 * tests cover our branches (missing records, malformed input, duplicate
 * Stripe events, store errors); the HTTP integration suite runs the same
 * methods against Postgres.
 */

const CART = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const HASH = "a".repeat(64)

type Row = Record<string, any>

function fakeService(rows: Row[] = []) {
  const events = new Set<string>()
  const svc: any = Object.create(OrderAccessModuleService.prototype)
  Object.assign(svc, {
    rows,
    events,
    listOrderAccesses: jest.fn(async (f: Row) =>
      rows.filter((r) => Object.entries(f).every(([k, v]) => r[k] === v))
    ),
    createOrderAccesses: jest.fn(async (r: Row) => {
      const row = { id: `oa_${rows.length + 1}`, ...r }
      rows.push(row)
      return row
    }),
    updateOrderAccesses: jest.fn(async (u: Row) => {
      Object.assign(
        rows.find((r) => r.id === u.id)!,
        u
      )
    }),
    createProcessedStripeEvents: jest.fn(async (e: Row) => {
      if (events.has(e.id)) {
        throw Object.assign(new Error("insert failed"), { code: "23505" })
      }
      events.add(e.id)
    }),
    deleteProcessedStripeEvents: jest.fn(async (id: string) => {
      events.delete(id)
    }),
  })
  return svc as OrderAccessModuleService & {
    rows: Row[]
    createProcessedStripeEvents: jest.Mock
    updateOrderAccesses: jest.Mock
  }
}

describe("order access records", () => {
  it("ensureOrderRef creates once with an unusable token, then reuses", async () => {
    const svc = fakeService()
    const { order_ref } = await svc.ensureOrderRef(CART)
    expect(order_ref).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(svc.rows).toHaveLength(1)
    expect(svc.rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(await svc.ensureOrderRef(CART)).toEqual({ order_ref })
    expect(svc.rows).toHaveLength(1)
  })

  it("issueAccess returns a token that resolves; rotation invalidates the old one", async () => {
    const svc = fakeService()
    const a = await svc.issueAccess(CART)
    expect(await svc.resolveAccess(a.order_ref, a.access_token)).toBe(CART)
    const b = await svc.issueAccess(CART)
    expect(b.order_ref).toBe(a.order_ref)
    expect(await svc.resolveAccess(a.order_ref, a.access_token)).toBeNull()
    expect(await svc.resolveAccess(b.order_ref, b.access_token)).toBe(CART)
  })

  it("rotateToken and setBinding need an existing record", async () => {
    const svc = fakeService()
    await expect(svc.rotateToken(CART)).rejects.toThrow(/No order access/)
    await expect(svc.setBinding(CART, "payses_1", HASH)).rejects.toThrow(
      /No order access/
    )
  })

  it("setBinding validates the hash and stores hash and session", async () => {
    const svc = fakeService()
    await svc.ensureOrderRef(CART)
    for (const bad of ["", "A".repeat(64), "a".repeat(63), `${HASH}0`]) {
      await expect(svc.setBinding(CART, "payses_1", bad)).rejects.toThrow(
        /Invalid binding/
      )
    }
    expect(svc.updateOrderAccesses).not.toHaveBeenCalled()
    await svc.setBinding(CART, "payses_1", HASH)
    expect(svc.rows[0]).toMatchObject({
      binding_hash: HASH,
      bound_session_id: "payses_1",
    })
    expect(await svc.findByCart(CART)).toBe(svc.rows[0])
    expect(await svc.findByCart("cart_other")).toBeNull()
  })

  it.each([
    ["a malformed ref", "short", "t"],
    ["a non-string ref", 42, "t"],
    ["an unknown ref", "AbCdEfGhIjKlMnOpQrStUv", "t"],
    ["a missing token", "AbCdEfGhIjKlMnOpQrStUv", undefined],
    ["a token array", "AbCdEfGhIjKlMnOpQrStUv", ["t"]],
  ])("resolveAccess: %s gives null", async (_n, ref, token) => {
    const svc = fakeService([
      {
        id: "oa_1",
        cart_id: CART,
        order_ref: "AbCdEfGhIjKlMnOpQrStUv",
        token_hash: hashAccessToken("good"),
      },
    ])
    expect(await svc.resolveAccess(ref, token)).toBeNull()
  })

  it("tokenMatches refuses a malformed stored hash", () => {
    expect(tokenMatches("t", "not-a-hash")).toBe(false)
    expect(tokenMatches("t", null)).toBe(false)
    expect(tokenMatches("good", hashAccessToken("good"))).toBe(true)
  })
})

describe("markAttention (conditional UPDATE)", () => {
  function knexFake(updated: number) {
    const calls: unknown[][] = []
    const builder: any = {
      where: (...a: unknown[]) => (calls.push(["where", ...a]), builder),
      whereNull: (...a: unknown[]) => (
        calls.push(["whereNull", ...a]),
        builder
      ),
      update: async (...a: unknown[]) => (
        calls.push(["update", ...a]),
        updated
      ),
    }
    const knex: any = (table: string) => (calls.push(["table", table]), builder)
    knex.fn = { now: () => "now()" }
    return { manager: { getKnex: () => knex }, calls }
  }

  it("true only when the row was still unmarked", async () => {
    const svc = fakeService()
    const first = knexFake(1)
    expect(
      await svc.markAttention(CART, "unreconciled", {
        manager: first.manager,
      } as never)
    ).toBe(true)
    expect(first.calls).toEqual([
      ["table", "order_access"],
      ["where", { cart_id: CART }],
      ["whereNull", "deleted_at"],
      ["whereNull", "attention_reason"],
      ["update", { attention_reason: "unreconciled", updated_at: "now()" }],
    ])
    const again = knexFake(0)
    expect(
      await svc.markAttention(CART, "binding_mismatch", {
        manager: again.manager,
      } as never)
    ).toBe(false)
  })
})

describe("Stripe event claims", () => {
  it("first delivery claims, a duplicate does not, a release allows the retry", async () => {
    const svc = fakeService()
    expect(
      await svc.claimStripeEvent("evt_1", "checkout.session.completed")
    ).toBe(true)
    expect(
      await svc.claimStripeEvent("evt_1", "checkout.session.completed")
    ).toBe(false)
    await svc.releaseStripeEvent("evt_1")
    expect(
      await svc.claimStripeEvent("evt_1", "checkout.session.completed")
    ).toBe(true)
  })

  it.each([
    ["duplicate key value violates unique constraint"],
    ["Processed stripe event with id: evt_1, already exists."],
  ])(
    "a unique violation reported only by message (%s) is a duplicate",
    async (msg) => {
      const svc = fakeService()
      svc.createProcessedStripeEvents.mockRejectedValueOnce(new Error(msg))
      expect(await svc.claimStripeEvent("evt_2", "t")).toBe(false)
    }
  )

  it("any other store error propagates (the webhook is retried)", async () => {
    const svc = fakeService()
    svc.createProcessedStripeEvents.mockRejectedValueOnce(
      Object.assign(new Error("connection terminated"), { code: "57P01" })
    )
    await expect(svc.claimStripeEvent("evt_3", "t")).rejects.toThrow(
      /connection terminated/
    )
    svc.createProcessedStripeEvents.mockRejectedValueOnce("not an error")
    await expect(svc.claimStripeEvent("evt_4", "t")).rejects.toBe(
      "not an error"
    )
  })
})

describe("resolveAccess with a signed link token (AG-016-05)", () => {
  const REF = "AbCdEfGhIjKlMnOpQrStUv"
  const { signOrderLink } = jest.requireActual("../../../lib/order-link")
  const prev = process.env.ORDER_LINK_SECRET
  beforeAll(() => {
    process.env.ORDER_LINK_SECRET = "k".repeat(40)
  })
  afterAll(() => {
    if (prev === undefined) delete process.env.ORDER_LINK_SECRET
    else process.env.ORDER_LINK_SECRET = prev
  })
  const row = { id: "oa_1", cart_id: CART, order_ref: REF, token_hash: HASH }

  it("accepts the link for its own order and no other", async () => {
    const svc = fakeService([
      row,
      {
        ...row,
        id: "oa_2",
        cart_id: "cart_other",
        order_ref: "ZyXwVuTsRqPoNmLkJiHgFe",
      },
    ])
    const t = signOrderLink(REF, Date.now() / 1000)
    expect(await svc.resolveAccess(REF, t)).toBe(CART)
    expect(await svc.resolveAccess("ZyXwVuTsRqPoNmLkJiHgFe", t)).toBeNull()
    expect(await svc.resolveAccess(REF, t + "x")).toBeNull()
  })

  it("refuses an expired link", async () => {
    const svc = fakeService([row])
    const t = signOrderLink(REF, Date.now() / 1000 - 91 * 86400)
    expect(await svc.resolveAccess(REF, t)).toBeNull()
  })

  it("verifies the link even for an unknown order_ref, so timing does not reveal which refs exist (B182-01)", async () => {
    const verify = verifyOrderLink as jest.Mock
    const svc = fakeService([row])
    const t = signOrderLink(REF, Date.now() / 1000)
    verify.mockClear()
    expect(await svc.resolveAccess("ZyXwVuTsRqPoNmLkJiHgFe", t)).toBeNull()
    expect(verify).toHaveBeenCalledTimes(1)
    expect(await svc.resolveAccess(REF, t)).toBe(CART)
    expect(verify).toHaveBeenCalledTimes(2)
  })
})
