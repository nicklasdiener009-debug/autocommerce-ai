import fc from "fast-check"
import { canonicalJson, paramsHash, sha256Hex } from "../canonical"
import { REDACTED, redactParams } from "../redact"
import {
  CATALOGUE,
  CATALOGUE_ACTIONS,
  catalogueView,
  hasOutsideEffect,
  lookupAction,
} from "../catalogue"

describe("canonicalJson", () => {
  it("sorts keys and drops whitespace", () => {
    expect(
      canonicalJson({ b: 1, a: [true, null, "x"], c: { z: 0, y: -0 } })
    ).toBe('{"a":[true,null,"x"],"b":1,"c":{"y":0,"z":0}}')
    expect(canonicalJson(Object.create(null))).toBe("{}")
    expect(canonicalJson("é\n")).toBe('"é\\n"')
  })

  it.each([
    [1.5, "safe integers"],
    [Number.NaN, "safe integers"],
    [Number.POSITIVE_INFINITY, "safe integers"],
    [2 ** 53, "safe integers"],
    [{ a: undefined }, "undefined"],
    [[undefined], "undefined"],
    [[1, , 2], "holes"],
    [() => 1, "function"],
    [Symbol("s"), "symbol"],
    [BigInt(1), "bigint"],
    [new Date(0), "plain objects"],
    [new Map(), "plain objects"],
    [{ [Symbol("k")]: 1 }, "symbol keys"],
  ])("rejects %p", (value, why) => {
    expect(() => canonicalJson(value)).toThrow(why)
  })

  it("rejects cycles and deep nesting, allows shared references", () => {
    const a: Record<string, unknown> = {}
    a.self = a
    expect(() => canonicalJson(a)).toThrow("circular")
    let deep: unknown = 1
    for (let i = 0; i < 40; i++) deep = [deep]
    expect(() => canonicalJson(deep)).toThrow("deeply")
    const shared = { x: 1 }
    expect(canonicalJson({ a: shared, b: shared })).toBe(
      '{"a":{"x":1},"b":{"x":1}}'
    )
  })

  it("round-trips through JSON.parse and ignores key order (property)", () => {
    const json = fc.letrec((tie) => ({
      value: fc.oneof(
        { depthSize: "small" },
        fc.constant(null),
        fc.boolean(),
        fc.maxSafeInteger(),
        fc.string(),
        fc.array(tie("value"), { maxLength: 4 }),
        fc.dictionary(fc.string(), tie("value"), { maxKeys: 4 })
      ),
    })).value
    fc.assert(
      fc.property(json, (v) => {
        const text = canonicalJson(v)
        const back = JSON.parse(text)
        expect(canonicalJson(back)).toBe(text)
        if (v && typeof v === "object" && !Array.isArray(v)) {
          const reversed = Object.fromEntries(Object.entries(v).reverse())
          expect(canonicalJson(reversed)).toBe(text)
        }
      })
    )
  })
})

describe("paramsHash", () => {
  const base = {
    action: "refund.execute",
    store_id: "store_a",
    resource: { type: "refund_request", id: "rr_1" },
    amount_minor: 1000,
    currency: "eur",
    params: { reason: "damaged", lines: [1, 2] },
  }
  it("is sha256 hex of the canonical fields", () => {
    expect(paramsHash(base)).toBe(
      sha256Hex(
        '{"action":"refund.execute","amount_minor":1000,"currency":"eur","params":{"lines":[1,2],"reason":"damaged"},"resource":{"id":"rr_1","type":"refund_request"},"store_id":"store_a"}'
      )
    )
    expect(paramsHash(base)).toMatch(/^[0-9a-f]{64}$/)
  })
  it("treats absent amount and currency as null", () => {
    const { amount_minor: _a, currency: _c, ...rest } = base
    expect(paramsHash(rest)).toBe(
      paramsHash({ ...rest, amount_minor: null, currency: null })
    )
  })
  it.each([
    { amount_minor: 1001 },
    { store_id: "store_b" },
    { store_id: null },
    { currency: "usd" },
    { action: "refund.request" },
    { resource: { type: "refund_request", id: "rr_2" } },
    { params: { reason: "damaged", lines: [2, 1] } },
  ])("changes when %j changes", (patch) => {
    expect(paramsHash({ ...base, ...patch })).not.toBe(paramsHash(base))
  })
  it("ignores extra resource fields and key order", () => {
    expect(
      paramsHash({
        ...base,
        resource: { id: "rr_1", type: "refund_request", extra: "x" } as never,
        params: { lines: [1, 2], reason: "damaged" },
      })
    ).toBe(paramsHash(base))
  })
})

describe("catalogue", () => {
  it("lists the frozen wave 1 actions", () => {
    expect([...CATALOGUE_ACTIONS].sort()).toEqual(
      [
        "ai.invoke",
        "campaign.activate",
        "campaign.draft",
        "customer_message.send",
        "market.activate",
        "order.cancel",
        "order.risk_release",
        "price.apply",
        "price.propose",
        "publication.publish",
        "refund.execute",
        "refund.request",
        "return.authorise",
        "store.activate",
        "supplier_order.cancel",
        "supplier_order.submit",
        "support.draft",
      ].sort()
    )
    expect(CATALOGUE["supplier_order.submit"]).toMatchObject({
      category: "restricted",
      effect: "financial",
      default_level: 0,
      simulation_level: 4,
      budget_category: "supplier_purchase",
      max_data_age_s: 900,
    })
    expect(CATALOGUE["campaign.activate"]).toMatchObject({
      simulation_level: 3,
      budget_category: "advertising",
    })
    expect(CATALOGUE["ai.invoke"]).toMatchObject({
      default_level: 0,
      budget_category: "ai",
    })
  })
  it("gives every financial entry a budget category", () => {
    for (const e of Object.values(CATALOGUE)) {
      if (e.effect === "financial") expect(e.budget_category).toBeDefined()
    }
  })
  it("resolves the governance family and nothing else", () => {
    expect(lookupAction("governance.pause.set")).toMatchObject({
      admin_only: true,
      effect: "internal",
    })
    for (const bad of [
      "governance.",
      "governance",
      "Governance.x",
      "governance.x-y",
      "toString",
      "__proto__",
      1,
      null,
    ]) {
      expect(lookupAction(bad)).toBeNull()
    }
    expect(lookupAction(`governance.${"a".repeat(200)}`)).toBeNull()
  })
  it("is frozen", () => {
    expect(() => {
      ;(CATALOGUE as any)["price.apply"].default_level = 5
    }).toThrow()
    expect(CATALOGUE["price.apply"].default_level).toBe(0)
  })
  it("classifies outside effects and renders a view", () => {
    expect(hasOutsideEffect({ effect: "external" })).toBe(true)
    expect(hasOutsideEffect({ effect: "financial" })).toBe(true)
    expect(hasOutsideEffect({ effect: "internal" })).toBe(false)
    const view = catalogueView()
    expect(view.actions).toHaveLength(17)
    expect(view.families[0].pattern).toBe("governance.*")
  })
})

describe("redactParams", () => {
  it("keeps safe structure and redacts personal-data keys and values", () => {
    expect(
      redactParams({
        order_id: "order_1",
        quantity: 2,
        lines: [{ sku: "A", customer_email: "x" }],
        note: "write to a@b.nl",
        nested: { shipping_address: { line: "x" }, ok: true, n: null },
      })
    ).toEqual({
      order_id: "order_1",
      quantity: 2,
      lines: [{ sku: "A", customer_email: REDACTED }],
      note: REDACTED,
      nested: { shipping_address: REDACTED, ok: true, n: null },
    })
    let deep: unknown = "x"
    for (let i = 0; i < 40; i++) deep = [deep]
    expect(JSON.stringify(redactParams({ deep }))).toContain(REDACTED)
  })

  it("redacts key text that is an e-mail address or phone number (SEC-0915-16)", () => {
    expect(
      redactParams({
        "jane@example.com": "x",
        "+31 6 12345678": 1,
        safe: { "a@b.nl": true, ok: 1 },
      })
    ).toEqual({
      [`${REDACTED}_1`]: REDACTED,
      [`${REDACTED}_2`]: REDACTED,
      safe: { [`${REDACTED}_1`]: REDACTED, ok: 1 },
    })
  })
})
