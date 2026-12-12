import { LIFECYCLE_MODULE } from "../../../../../modules/lifecycle"
import { LifecycleError } from "../../../../../modules/lifecycle/errors"
import { GET } from "../[link_id]/route"
import { ROUTE_ID, notFound, parse, sendError } from "../shared"
import { z } from "@medusajs/framework/zod"

const svc = { listEvents: jest.fn() }
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (link_id?: string) =>
  ({
    params: { link_id },
    scope: {
      resolve: (k: string) => (k === LIFECYCLE_MODULE ? svc : undefined),
    },
  }) as any
beforeEach(() => jest.resetAllMocks())

describe("GET /admin/ac/lifecycle/:link_id", () => {
  it("404s malformed ids without a lookup", async () => {
    for (const id of [undefined, "", "a b", "x".repeat(129), "a/b"]) {
      const r = res()
      await GET(req(id), r)
      expect(r.statusCode).toBe(404)
    }
    expect(svc.listEvents).not.toHaveBeenCalled()
  })

  it("404s a record without events", async () => {
    svc.listEvents.mockResolvedValue([])
    const r = res()
    await GET(req("link_1"), r)
    expect(r.statusCode).toBe(404)
  })

  it("current state is the `to` of the last event", async () => {
    const events = [{ to: 1 }, { to: 5 }, { to: 3 }]
    svc.listEvents.mockResolvedValue(events)
    const r = res()
    await GET(req("link_1"), r)
    expect(r.body).toEqual({ link_id: "link_1", current_state: 3, events })
  })

  it("maps LifecycleError and rethrows the rest", async () => {
    svc.listEvents.mockRejectedValueOnce(
      new LifecycleError("busy", 423, "busy")
    )
    const r = res()
    await GET(req("link_1"), r)
    expect(r.statusCode).toBe(423)
    svc.listEvents.mockRejectedValueOnce(new Error("boom"))
    await expect(GET(req("link_1"), res())).rejects.toThrow("boom")
  })
})

describe("shared helpers", () => {
  it("ROUTE_ID accepts ids and rejects separators", () => {
    expect(ROUTE_ID.test("a_B-9")).toBe(true)
    expect(ROUTE_ID.test("a.b")).toBe(false)
    expect(ROUTE_ID.test("")).toBe(false)
  })
  it("parse treats a missing value as {} and truncates the message to 300", () => {
    const schema = z.strictObject({ n: z.string().max(1) })
    const r = res()
    expect(parse(schema, undefined, r)).toBeUndefined()
    expect(r.statusCode).toBe(400)
    expect(r.body.message.startsWith("n:")).toBe(true)
    const s2 = z.strictObject({ [`k${"x".repeat(400)}`]: z.string() })
    const r2 = res()
    parse(s2, {}, r2)
    expect(r2.body.message.length).toBe(300)
    expect(parse(z.strictObject({}), undefined, res())).toEqual({})
  })
  it("notFound / sendError shapes", () => {
    const r = res()
    notFound(r, "thing")
    expect(r.body).toEqual({ code: "not_found", message: "thing not found" })
  })
})
