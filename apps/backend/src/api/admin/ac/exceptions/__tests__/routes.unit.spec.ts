import { OPS_EXCEPTION_MODULE } from "../../../../../modules/ops-exception"
import { GET as list } from "../route"
import { GET as one } from "../[id]/route"
import { POST as dismiss } from "../[id]/dismiss/route"
import { POST as note } from "../[id]/note/route"
import { POST as resolve } from "../[id]/resolve/route"

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}

const service = {
  list: jest.fn(),
  getException: jest.fn(),
  resolve: jest.fn(),
  dismiss: jest.fn(),
  addNote: jest.fn(),
}
const listUsers = jest.fn()

function req(over: Record<string, unknown> = {}) {
  return {
    params: { id: "exc_1" },
    query: {},
    body: { store_id: "store_1", note_code: "investigated" },
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: {
      resolve: (k: string) => {
        if (k === OPS_EXCEPTION_MODULE) return service
        if (k === "user") return { listUsers }
        throw new Error(`unexpected ${k}`)
      },
    },
    ...over,
  } as any
}

beforeEach(() => {
  jest.resetAllMocks()
  listUsers.mockResolvedValue([{ id: "user_1" }])
})

describe("GET /admin/ac/exceptions", () => {
  it("requires a store and rejects unknown or out-of-range query keys with 400", async () => {
    for (const query of [
      {},
      { store_id: "s", extra: "1" },
      { store_id: "s", limit: "0" },
      { store_id: "s", limit: "201" },
      { store_id: "s", offset: "-1" },
      { store_id: "s", status: "nope" },
      { store_id: "bad id!" },
    ]) {
      const r = res()
      await list(req({ query }), r)
      expect(r.statusCode).toBe(400)
      expect(r.body.code).toBe("invalid_request")
    }
    expect(service.list).not.toHaveBeenCalled()
  })

  it("lists with defaults and echoes the paging", async () => {
    service.list.mockResolvedValue({ exceptions: [{ id: "e" }], count: 1 })
    const r = res()
    await list(req({ query: { store_id: "store_1" } }), r)
    expect(service.list).toHaveBeenCalledWith({
      store_id: "store_1",
      limit: 50,
      offset: 0,
    })
    expect(r.body).toEqual({
      exceptions: [{ id: "e" }],
      count: 1,
      limit: 50,
      offset: 0,
    })
  })

  it("maps coded errors and rethrows unknown ones", async () => {
    service.list.mockRejectedValueOnce({
      code: "bad_scope",
      status: 403,
      message: "m",
    })
    const r = res()
    await list(req({ query: { store_id: "s" } }), r)
    expect([r.statusCode, r.body]).toEqual([
      403,
      { code: "bad_scope", message: "m" },
    ])
    service.list.mockRejectedValueOnce(new Error("boom"))
    await expect(
      list(req({ query: { store_id: "s" } }), res())
    ).rejects.toThrow("boom")
  })
})

describe("GET /admin/ac/exceptions/:id", () => {
  it("404s a malformed id before touching the service", async () => {
    const r = res()
    await one(req({ params: { id: "a/b" }, query: { store_id: "s" } }), r)
    expect(r.statusCode).toBe(404)
    expect(service.getException).not.toHaveBeenCalled()
  })

  it("needs the store scope and passes it to the service", async () => {
    const bad = res()
    await one(req({ query: {} }), bad)
    expect(bad.statusCode).toBe(400)
    service.getException.mockResolvedValue({ id: "exc_1" })
    const r = res()
    await one(req({ query: { store_id: "store_1" } }), r)
    expect(service.getException).toHaveBeenCalledWith("exc_1", "store_1")
    expect(r.body).toEqual({ exception: { id: "exc_1" } })
  })

  it("a missing exception surfaces its coded 404", async () => {
    service.getException.mockRejectedValue({
      code: "not_found",
      status: 404,
      message: "gone",
    })
    const r = res()
    await one(req({ query: { store_id: "s" } }), r)
    expect(r.statusCode).toBe(404)
  })
})

describe("POST /admin/ac/exceptions/:id/(resolve|dismiss|note)", () => {
  const routes = [
    ["resolve", resolve, "resolve"],
    ["dismiss", dismiss, "dismiss"],
    ["note", note, "addNote"],
  ] as const

  it.each(routes)(
    "%s: an API key or missing auth gets 403 and changes nothing",
    async (_n, h) => {
      for (const auth_context of [
        undefined,
        { actor_type: "api-key", actor_id: "apk_1" },
        { actor_type: "user" },
        { actor_type: "user", actor_id: "bad id" },
      ]) {
        const r = res()
        await h(req({ auth_context }), r)
        expect(r.statusCode).toBe(403)
        expect(r.body.code).toBe("forbidden")
      }
      // A user id that no longer exists is refused too.
      listUsers.mockResolvedValue([])
      const r = res()
      await h(req(), r)
      expect(r.statusCode).toBe(403)
      for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled()
    }
  )

  it.each(routes)("%s: validates the id and a strict body", async (_n, h) => {
    const bad = res()
    await h(req({ params: { id: "a b" } }), bad)
    expect(bad.statusCode).toBe(404)
    for (const body of [
      {},
      { store_id: "s" },
      { store_id: "s", note_code: "free text" },
      { store_id: "s", note_code: "investigated", extra: 1 },
    ]) {
      const r = res()
      await h(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled()
  })

  it("resolve and dismiss return the exception and record the admin as actor", async () => {
    service.resolve.mockResolvedValue({ id: "exc_1", status: "resolved" })
    service.dismiss.mockResolvedValue({ id: "exc_1", status: "dismissed" })
    const a = res()
    await resolve(req(), a)
    expect(a.body).toEqual({ exception: { id: "exc_1", status: "resolved" } })
    expect(service.resolve).toHaveBeenCalledWith(
      "exc_1",
      { store_id: "store_1", note_code: "investigated" },
      { type: "admin", id: "user_1" }
    )
    const b = res()
    await dismiss(req(), b)
    expect(b.body.exception.status).toBe("dismissed")
    expect(service.dismiss).toHaveBeenCalledTimes(1)
  })

  it("note answers 201 with the event", async () => {
    service.addNote.mockResolvedValue({ id: "ev1" })
    const r = res()
    await note(req(), r)
    expect(r.statusCode).toBe(201)
    expect(r.body).toEqual({ event: { id: "ev1" } })
  })

  it("service errors map to their code, unknown errors propagate", async () => {
    service.resolve.mockRejectedValueOnce({
      code: "invalid_transition",
      status: 409,
      message: "already resolved",
    })
    const r = res()
    await resolve(req(), r)
    expect([r.statusCode, r.body.code]).toEqual([409, "invalid_transition"])
    service.resolve.mockRejectedValueOnce(new Error("db"))
    await expect(resolve(req(), res())).rejects.toThrow("db")
  })
})
