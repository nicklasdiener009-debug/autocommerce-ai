import {
  cancelBody,
  checkReturnLines,
  proveOrder,
  returnableLines,
  requestCancel,
  returnBody,
  returnKey,
  sameEmail,
  type CancelDeps,
} from ".."

/** Order proof, cancel request and return key (AG-016-01). Synthetic data. */

const order = {
  id: "order_1",
  email: "Guest@Example.test",
  sales_channel_id: "sc_a",
}

const deps = (orders: unknown[] = [order], cartOrder = "order_1") => ({
  query: {
    graph: async (cfg: any) =>
      cfg.entity === "order_cart"
        ? { data: [{ order_id: cartOrder }] }
        : { data: orders },
  },
  resolveAccess: async (ref: unknown, token: unknown) =>
    ref === "REF" && token === "tok" ? "cart_1" : null,
})

describe("sameEmail", () => {
  it("compares canonical addresses and never matches non-strings", () => {
    expect(sameEmail(" GUEST@example.test ", "guest@EXAMPLE.test")).toBe(true)
    expect(sameEmail("a@example.test", "b@example.test")).toBe(false)
    expect(sameEmail(null, "a@example.test")).toBe(false)
    expect(sameEmail("a@example.test", undefined)).toBe(false)
    expect(sameEmail("", "")).toBe(false)
  })
})

describe("proveOrder", () => {
  const proof = { display_id: 7, email: "guest@example.test" }

  it("proves by display id and canonical e-mail", async () => {
    expect(await proveOrder(deps(), "sc_a", proof)).toEqual({
      order_id: "order_1",
      identity: "order_email",
    })
  })

  it("upgrades to order_token only when the token resolves to the same order", async () => {
    const withToken = { ...proof, order_ref: "REF", token: "tok" }
    expect(await proveOrder(deps(), "sc_a", withToken)).toEqual({
      order_id: "order_1",
      identity: "order_token",
    })
    expect(
      await proveOrder(deps([order], "order_2"), "sc_a", withToken)
    ).toBeNull()
    expect(
      await proveOrder(deps(), "sc_a", { ...withToken, token: "bad" })
    ).toBeNull()
  })

  it("returns null for unknown, other-store and wrong-e-mail orders", async () => {
    expect(await proveOrder(deps([]), "sc_a", proof)).toBeNull()
    expect(
      await proveOrder(
        deps([{ ...order, sales_channel_id: "sc_b" }]),
        "sc_a",
        proof
      )
    ).toBeNull()
    expect(
      await proveOrder(deps([{ ...order, id: "" }]), "sc_a", proof)
    ).toBeNull()
    expect(
      await proveOrder(deps(), "sc_a", { ...proof, email: "x@example.test" })
    ).toBeNull()
  })
})

describe("requestCancel", () => {
  const input = {
    order_id: "order_1",
    store_id: "sc_a",
    identity: "order_email" as const,
    reason: "other" as const,
  }
  const fake = (
    statuses: string[],
    fail: unknown[] = []
  ): CancelDeps & { moves: any[] } => {
    const moves: any[] = []
    return {
      moves,
      get: async () => {
        const s = statuses.shift()
        if (s === undefined)
          throw Object.assign(new Error("nf"), { code: "not_found" })
        return { status: s }
      },
      ensure: async () => ({ order_ops: { status: "received" } }),
      transition: async (i) => {
        const f = fail.shift()
        if (f) throw f
        moves.push(i)
        return { status: "cancellation_requested" }
      },
    }
  }

  it("moves a cancellable order once", async () => {
    const d = fake(["routed"])
    expect(await requestCancel(d, input)).toEqual({
      ok: true,
      status: "cancellation_requested",
    })
    expect(d.moves[0]).toMatchObject({
      expected_from: "routed",
      path: ["cancellation_requested"],
      actor: { type: "system", id: "customer_self_service" },
      reason_code: "customer_cancel:order_email:other",
    })
  })

  it("is idempotent and refuses late states", async () => {
    expect(
      await requestCancel(fake(["cancellation_requested"]), input)
    ).toEqual({ ok: true, status: "cancellation_requested" })
    for (const s of [
      "fulfilled",
      "completed",
      "cancelled",
      "manual_intervention",
    ])
      expect(await requestCancel(fake([s]), input)).toEqual({
        ok: false,
        code: "not_cancellable",
      })
  })

  it("ensures a missing record, retries once on a race, maps refusals", async () => {
    expect((await requestCancel(fake([]), input)).ok).toBe(true)
    const race = Object.assign(new Error("r"), { code: "state_changed" })
    const d = fake(["routed", "in_fulfilment"], [race])
    expect((await requestCancel(d, input)).ok).toBe(true)
    expect(d.moves[0].expected_from).toBe("in_fulfilment")
    await expect(
      requestCancel(fake(["routed", "routed"], [race, race]), input)
    ).rejects.toBe(race)
    for (const code of ["invalid_transition", "admin_required"])
      expect(
        await requestCancel(
          fake(["routed"], [Object.assign(new Error(), { code })]),
          input
        )
      ).toEqual({ ok: false, code: "not_cancellable" })
    await expect(
      requestCancel(fake(["routed"], [new Error("db")]), input)
    ).rejects.toThrow("db")
    const broken = fake([])
    broken.get = async () => {
      throw null
    }
    await expect(requestCancel(broken, input)).rejects.toBeNull()
  })
})

describe("returnKey and bodies", () => {
  it("derives one key per order, lines and reason, independent of line order", () => {
    const a = returnKey(
      "o",
      [
        { order_line_id: "b", quantity: 1 },
        { order_line_id: "a", quantity: 2 },
      ],
      "damaged"
    )
    const b = returnKey(
      "o",
      [
        { order_line_id: "a", quantity: 2 },
        { order_line_id: "b", quantity: 1 },
      ],
      "damaged"
    )
    expect(a).toBe(b)
    expect(a).toMatch(/^selfsvc:[0-9a-f]{40}$/)
    expect(returnKey("o", undefined, "damaged")).not.toBe(a)
    expect(returnKey("o", undefined, "other")).not.toBe(
      returnKey("o", undefined, "damaged")
    )
  })

  it("validates the proof shape", () => {
    const email = "a@example.test"
    expect(
      cancelBody.safeParse({ order: { display_id: 1, email } }).success
    ).toBe(true)
    expect(
      cancelBody.safeParse({ order: { display_id: 0, email } }).success
    ).toBe(false)
    expect(
      cancelBody.safeParse({ order: { display_id: 1, email, token: "t" } })
        .success
    ).toBe(false)
    expect(
      returnBody.safeParse({
        order: { display_id: 1, email },
        reason_code: "nope",
      }).success
    ).toBe(false)
  })
})

describe("returnable lines", () => {
  const items = [
    { order_line_id: "a", title: "A", variant_title: null, quantity: 3 },
  ]
  it("subtracts every return that is not rejected or cancelled", () => {
    const lines = returnableLines(items, [
      { status: "under_review", lines: [{ order_line_id: "a", quantity: 1 }] },
      { status: "closed", lines: [{ order_line_id: "a", quantity: 1 }] },
      { status: "rejected", lines: [{ order_line_id: "a", quantity: 1 }] },
      { status: "cancelled", lines: [{ order_line_id: "a", quantity: 1 }] },
    ])
    expect(lines[0].returnable_quantity).toBe(1)
    expect(checkReturnLines(lines, [{ order_line_id: "a", quantity: 1 }])).toBe(
      null
    )
    expect(checkReturnLines(lines, [{ order_line_id: "a", quantity: 2 }])).toBe(
      "quantity_exceeds_order"
    )
    expect(checkReturnLines(lines, [{ order_line_id: "b", quantity: 1 }])).toBe(
      "line_not_in_order"
    )
  })
})
