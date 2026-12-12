import {
  cancelBody,
  cancelCaseText,
  emailLimitKey,
  planReturn,
  privacyBody,
  returnableLines,
  proveOrder,
  tokenOrder,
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
  display_id: 7,
}

const deps = (orders: unknown[] = [order], cartOrder = "order_1") => ({
  query: {
    graph: async (cfg: any) =>
      cfg.entity === "order_cart"
        ? {
            data:
              cfg.filters.cart_id === "cart_1" ? [{ order_id: cartOrder }] : [],
          }
        : {
            data: (orders as any[]).filter((o) =>
              cfg.filters.id ? o.id === cfg.filters.id : true
            ),
          },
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

describe("tokenOrder and proveOrder", () => {
  const proof = { display_id: 7, email: "guest@example.test" }
  const withToken = { ...proof, order_ref: "REF", token: "tok" }

  it("tokenOrder names the token's order only when its display id matches", async () => {
    expect(await tokenOrder(deps(), proof, "sc_a")).toBeNull()
    expect(await tokenOrder(deps(), withToken, "sc_a")).toBe("order_1")
    expect(
      await tokenOrder(deps(), { ...withToken, display_id: 8 }, "sc_a")
    ).toBeNull()
    expect(
      await tokenOrder(deps(), { ...withToken, token: "bad" }, "sc_a")
    ).toBeNull()
    expect(
      await tokenOrder(deps([order], "order_2"), withToken, "sc_a")
    ).toBeNull()
    expect(await tokenOrder(deps([order], ""), withToken, "sc_a")).toBeNull()
  })

  it("a token of another store's order names nothing (IR-W2-87 Low-1)", async () => {
    expect(await tokenOrder(deps(), withToken, "sc_b")).toBeNull()
  })

  it("always runs all lookups when a reference is given", async () => {
    const d = deps()
    const spy = jest.spyOn(d.query, "graph")
    await tokenOrder(d, { ...withToken, token: "bad" }, "sc_a")
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it("proves by display id and canonical e-mail", async () => {
    expect(await proveOrder(deps(), "sc_a", proof, null)).toEqual({
      order_id: "order_1",
      identity: "order_email",
    })
  })

  it("with a reference, needs the token's order to be this order", async () => {
    expect(await proveOrder(deps(), "sc_a", withToken, "order_1")).toEqual({
      order_id: "order_1",
      identity: "order_token",
    })
    expect(await proveOrder(deps(), "sc_a", withToken, null)).toBeNull()
    expect(await proveOrder(deps(), "sc_a", withToken, "order_2")).toBeNull()
  })

  it("returns null for unknown, other-store and wrong-e-mail orders", async () => {
    expect(await proveOrder(deps([]), "sc_a", proof, null)).toBeNull()
    expect(
      await proveOrder(
        deps([{ ...order, sales_channel_id: "sc_b" }]),
        "sc_a",
        proof,
        null
      )
    ).toBeNull()
    expect(
      await proveOrder(deps([{ ...order, id: "" }]), "sc_a", proof, null)
    ).toBeNull()
    expect(
      await proveOrder(
        deps(),
        "sc_a",
        { ...proof, email: "x@example.test" },
        null
      )
    ).toBeNull()
  })

  it("emailLimitKey is the canonical form", () => {
    expect(emailLimitKey(" A@Example.test ")).toBe("a@example.test")
  })
})

describe("planReturn", () => {
  const ordered = [
    { order_line_id: "a", quantity: 2 },
    { order_line_id: "b", quantity: 1 },
  ]
  const open = (status: string, q = 1) => ({
    status,
    lines: [{ order_line_id: "a", quantity: q }],
  })

  it("requests every unit left, skipping rejected and cancelled returns", () => {
    expect(planReturn(ordered, [], undefined)).toEqual({
      ok: true,
      lines: ordered,
    })
    expect(
      planReturn(
        ordered,
        [open("under_review"), open("rejected"), open("cancelled")],
        undefined
      )
    ).toEqual({
      ok: true,
      lines: [
        { order_line_id: "a", quantity: 1 },
        { order_line_id: "b", quantity: 1 },
      ],
    })
    expect(
      planReturn(
        ordered,
        [
          open("closed", 2),
          {
            status: "authorised",
            lines: [{ order_line_id: "b", quantity: 1 }],
          },
        ],
        undefined
      )
    ).toEqual({ ok: false, code: "return_already_requested" })
    expect(planReturn([], [], undefined)).toEqual({
      ok: false,
      code: "not_found",
    })
  })

  it("checks given lines against what is left", () => {
    const one = [{ order_line_id: "a", quantity: 1 }]
    expect(planReturn(ordered, [open("in_transit")], one)).toEqual({
      ok: true,
      lines: one,
    })
    expect(planReturn(ordered, [open("in_transit", 2)], one)).toEqual({
      ok: false,
      code: "return_already_requested",
    })
    expect(
      planReturn(ordered, [], [{ order_line_id: "z", quantity: 1 }])
    ).toEqual({
      ok: false,
      code: "line_not_in_order",
    })
    // More than ever ordered is left to the workflow (quantity_exceeds_order).
    const many = [{ order_line_id: "a", quantity: 5 }]
    expect(planReturn(ordered, [open("in_transit", 2)], many)).toEqual({
      ok: true,
      lines: many,
    })
    // Lines of other orders in a stored return are ignored.
    expect(
      planReturn(
        ordered,
        [{ status: "requested", lines: [{ order_line_id: "z", quantity: 1 }] }],
        one
      )
    ).toEqual({ ok: true, lines: one })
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

  it("cancel case text holds ids and codes only", () => {
    expect(cancelCaseText("order_1", "other")).toContain("order_1")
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

describe("returnableLines", () => {
  it("counts like planReturn and never goes below 0", () => {
    const items = [
      { order_line_id: "a", title: "A", variant_title: null, quantity: 2 },
      { order_line_id: "b", title: "B", variant_title: "x", quantity: 1 },
    ]
    const returns = [
      { status: "closed", lines: [{ order_line_id: "a", quantity: 1 }] },
      { status: "cancelled", lines: [{ order_line_id: "b", quantity: 1 }] },
      { status: "under_review", lines: [{ order_line_id: "b", quantity: 3 }] },
    ]
    expect(
      returnableLines(items, returns).map((l) => l.returnable_quantity)
    ).toEqual([1, 0])
  })
})

describe("privacy request message hardening (B125-09)", () => {
  const base = { kind: "access", email: "a@example.test", language: "en" }
  const parse = (message?: string) =>
    privacyBody.safeParse(message === undefined ? base : { ...base, message })

  it("strips NUL, controls, bidi and BOM, and normalises line breaks", () => {
    const r = parse("hi\u0000 th\u202eere\u0007\ufeff\r\nbye")
    expect(r.success && r.data.message).toBe("hi there\nbye")
  })

  it("replaces lone surrogates with U+FFFD", () => {
    const r = parse("a\ud800b\udc00c")
    expect(r.success && r.data.message).toBe("a\ufffdb\ufffdc")
  })

  it("keeps a valid surrogate pair and NFC-normalises", () => {
    const r = parse("e\u0301 \u{1F600}")
    expect(r.success && r.data.message).toBe("\u00e9 \u{1F600}")
  })

  it("refuses invisible-only text but allows blank or absent", () => {
    expect(parse("\u0000\u202e\u200b ").success).toBe(false)
    expect(parse("\u0000\u202e").success).toBe(false)
    expect(parse("   ").success).toBe(true)
    expect(parse().success).toBe(true)
  })

  it("refuses an over-long cleaned message", () => {
    expect(parse("x".repeat(5_001)).success).toBe(false)
  })
})
