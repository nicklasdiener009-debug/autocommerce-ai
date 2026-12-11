import { FinanceError } from "../../../../../lib/finance/errors"
import {
  entryBody,
  reconciliationBody,
  requireUser,
  sendError,
} from "../shared"
import { decisionBody, listQuery } from "../../exceptions/shared"

const res = () => {
  const r: any = { statusCode: 0, body: undefined }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (auth: unknown, users: unknown[] = [{ id: "user_1" }]) =>
  ({
    auth_context: auth,
    scope: { resolve: () => ({ listUsers: async () => users }) },
  }) as never

describe("finance admin shared", () => {
  it("maps coded errors, including ones that lost their class in a workflow", () => {
    const a = res()
    sendError(a, new FinanceError("entry_not_found", 404, "entry not found"))
    expect([a.statusCode, a.body]).toEqual([
      404,
      { code: "entry_not_found", message: "entry not found" },
    ])
    const b = res()
    sendError(b, { code: "scope_too_large", status: 400, message: "m" })
    expect(b.statusCode).toBe(400)
    expect(() => sendError(res(), new Error("boom"))).toThrow("boom")
    expect(() => sendError(res(), { code: "x", status: 500 })).toThrow()
    expect(() => sendError(res(), { code: "Bad Code", status: 400 })).toThrow()
    expect(() => sendError(res(), null)).toThrow()
  })
  it("requires an existing admin user", async () => {
    expect(
      await requireUser(req({ actor_type: "user", actor_id: "user_1" }), res())
    ).toBe("user_1")
    for (const [auth, users] of [
      [{ actor_type: "api-key", actor_id: "apk_1" }, [{ id: "apk_1" }]],
      [{ actor_type: "user", actor_id: "user_gone" }, []],
      [{ actor_type: "user", actor_id: "bad id" }, [{ id: "x" }]],
      [undefined, []],
    ] as const) {
      const r = res()
      expect(await requireUser(req(auth, users as never), r)).toBeUndefined()
      expect(r.statusCode).toBe(403)
    }
  })
  it("admin entry bodies allow adjustment and correction only", () => {
    const common = {
      store_id: "sc_a",
      amount_minor: -5,
      currency: "eur",
      source_ref: "r",
      idempotency_key: "k",
      occurred_at: "2026-12-01T00:00:00Z",
    }
    expect(
      entryBody.safeParse({
        ...common,
        kind: "adjustment",
        status: "confirmed",
      }).success
    ).toBe(true)
    expect(
      entryBody.safeParse({
        ...common,
        kind: "correction",
        corrects_entry_id: "fent_1",
      }).success
    ).toBe(true)
    expect(
      entryBody.safeParse({
        ...common,
        kind: "supplier_cost",
        status: "confirmed",
      }).success
    ).toBe(false)
    expect(
      entryBody.safeParse({
        ...common,
        kind: "adjustment",
        status: "confirmed",
        amount_minor: 1.5,
      }).success
    ).toBe(false)
    expect(
      entryBody.safeParse({
        ...common,
        kind: "adjustment",
        status: "confirmed",
        source: "stripe",
      }).success
    ).toBe(false)
  })
  it("reconciliation and exception schemas", () => {
    expect(
      reconciliationBody.safeParse({
        store_id: "s",
        from: "2026-12-02T00:00:00Z",
        to: "2026-12-01T00:00:00Z",
      }).success
    ).toBe(false)
    expect(
      reconciliationBody.safeParse({
        store_id: "s",
        from: "2026-12-01T00:00:00Z",
        to: "2026-12-02T00:00:00Z",
      }).success
    ).toBe(true)
    expect(listQuery.safeParse({}).success).toBe(false)
    expect(listQuery.parse({ store_id: "s" }).limit).toBe(50)
    expect(
      decisionBody.safeParse({ store_id: "s", note_code: "free text" }).success
    ).toBe(false)
  })
})
