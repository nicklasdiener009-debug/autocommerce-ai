import { LaunchError } from "../../../../../lib/launch/publish/errors"
import { LifecycleError } from "../../../../../modules/lifecycle/errors"
import { StoreLaunchError } from "../../../../../modules/store-launch/errors"
import { ProductValidationError } from "../../../../../modules/product-validation/errors"
import { ValidationError } from "../../../../../lib/validation/run/run"
import { requireUser, sendError } from "../shared"
import { GET as listEvents } from "../events/route"
import { GET as getEvent } from "../events/[id]/route"
import { GET as listPackages, POST as buildPkg } from "../packages/route"
import { GET as getPkg } from "../packages/[id]/route"
import { POST as accept } from "../packages/[id]/accept/route"
import { POST as requestApproval } from "../packages/[id]/approvals/route"
import { POST as publishRoute } from "../publish/route"
import { POST as rollbackRoute } from "../rollback/route"
import { POST as unpublishRoute } from "../unpublish/route"

const stores = {
  listPublicationEvents: jest.fn(),
  getPublicationEvent: jest.fn(),
  listLaunchPackages: jest.fn(),
}
const lib = {
  buildPackage: jest.fn(),
  getPackage: jest.fn(),
  acceptLaunch: jest.fn(),
  requestPackageApproval: jest.fn(),
  publish: jest.fn(),
  rollback: jest.fn(),
  unpublish: jest.fn(),
}
jest.mock("../../../../../lib/launch/publish/medusa", () => ({
  containerLaunchDeps: () => ({ stores: mockStores() }),
}))
const mockStores = () => stores
jest.mock("../../../../../lib/launch/publish/package", () => ({
  buildPackage: (...a: unknown[]) => lib.buildPackage(...a),
  getPackage: (...a: unknown[]) => lib.getPackage(...a),
  acceptLaunch: (...a: unknown[]) => lib.acceptLaunch(...a),
  requestPackageApproval: (...a: unknown[]) => lib.requestPackageApproval(...a),
}))
jest.mock("../../../../../lib/launch/publish/publish", () => ({
  publish: (...a: unknown[]) => lib.publish(...a),
  rollback: (...a: unknown[]) => lib.rollback(...a),
  unpublish: (...a: unknown[]) => lib.unpublish(...a),
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const users = { listUsers: jest.fn() }
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: {},
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: { resolve: (k: string) => (k === "user" ? users : undefined) },
    ...over,
  }) as any

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
})

describe("requireUser", () => {
  it("returns the admin actor for an existing signed-in user", async () => {
    const r = res()
    expect(await requireUser(req(), r)).toEqual({
      actor_type: "admin",
      actor_id: "user_1",
    })
    expect(users.listUsers).toHaveBeenCalledWith({ id: "user_1" }, { take: 1 })
  })

  it("refuses API keys, missing auth, malformed ids and deleted users with 403", async () => {
    const cases = [
      { auth_context: { actor_type: "api-key", actor_id: "apk_1" } },
      { auth_context: undefined },
      { auth_context: { actor_type: "user" } },
      { auth_context: { actor_type: "user", actor_id: "a b" } },
      { auth_context: { actor_type: "user", actor_id: 7 } },
    ]
    for (const c of cases) {
      const r = res()
      expect(await requireUser(req(c), r)).toBeUndefined()
      expect(r.statusCode).toBe(403)
      expect(r.body.code).toBe("forbidden")
    }
    expect(users.listUsers).not.toHaveBeenCalled()
    users.listUsers.mockResolvedValue([])
    const r = res()
    expect(await requireUser(req(), r)).toBeUndefined()
    expect(r.statusCode).toBe(403)
  })
})

describe("sendError", () => {
  it("maps LaunchError with its details and the other coded errors", () => {
    let r = res()
    sendError(r, new LaunchError("not_ready", 409, "no", { checks: [1] }))
    expect(r.statusCode).toBe(409)
    expect(r.body).toEqual({ code: "not_ready", message: "no", checks: [1] })
    for (const e of [
      new StoreLaunchError("a", 404, "m"),
      new LifecycleError("a", 404, "m"),
      new ValidationError("a", 404, "m"),
      new ProductValidationError("a", 404, "m"),
    ]) {
      r = res()
      sendError(r, e)
      expect(r.statusCode).toBe(404)
      expect(r.body).toEqual({ code: "a", message: "m" })
    }
  })

  it("rethrows unknown errors so Medusa answers 500", () => {
    expect(() => sendError(res(), new Error("boom"))).toThrow("boom")
  })
})

describe("publish, unpublish, rollback", () => {
  const cases: [string, any, jest.Mock, Record<string, string>][] = [
    [
      "publish",
      publishRoute,
      lib.publish,
      { package_id: "pkg_1", approval_id: "apr_1", store_id: "s_1" },
    ],
    [
      "unpublish",
      unpublishRoute,
      lib.unpublish,
      { link_id: "l_1", store_id: "s_1" },
    ],
    [
      "rollback",
      rollbackRoute,
      lib.rollback,
      { event_id: "ev_1", store_id: "s_1" },
    ],
  ]
  it.each(cases)(
    "%s: API key gets 403 and nothing runs",
    async (_n, route, fn, body) => {
      const r = res()
      await route(
        req({ body, auth_context: { actor_type: "api-key", actor_id: "apk" } }),
        r
      )
      expect(r.statusCode).toBe(403)
      expect(fn).not.toHaveBeenCalled()
    }
  )

  it.each(cases)(
    "%s: strict body (400 on missing, stray or bad id)",
    async (_n, route, fn, body) => {
      const key = Object.keys(body)[0]
      for (const bad of [
        {},
        { ...body, stray: 1 },
        { ...body, [key]: "a b" },
        { ...body, [key]: "" },
      ]) {
        const r = res()
        await route(req({ body: bad }), r)
        expect(r.statusCode).toBe(400)
      }
      expect(fn).not.toHaveBeenCalled()
    }
  )

  it.each(cases.slice(0, 1).concat(cases.slice(2)))(
    "%s: a body without store_id answers 400 store_required and nothing runs",
    async (_n, route, fn, body) => {
      const { store_id: _s, ...rest } = body
      const r = res()
      await route(req({ body: rest }), r)
      expect(r.statusCode).toBe(400)
      expect(r.body.code).toBe("store_required")
      expect(fn).not.toHaveBeenCalled()
    }
  )

  it.each(cases)(
    "%s: 201 with the acting admin, coded errors mapped",
    async (_n, route, fn, body) => {
      fn.mockResolvedValueOnce({ ok: true })
      let r = res()
      await route(req({ body }), r)
      expect(r.statusCode).toBe(201)
      expect(r.body).toEqual({ ok: true })
      expect(fn.mock.calls[0][1]).toEqual(body)
      expect(fn.mock.calls[0][2]).toEqual({
        actor_type: "admin",
        actor_id: "user_1",
      })
      fn.mockRejectedValueOnce(new LaunchError("publication_busy", 423, "busy"))
      r = res()
      await route(req({ body }), r)
      expect(r.statusCode).toBe(423)
      fn.mockRejectedValueOnce(new Error("boom"))
      await expect(route(req({ body }), res())).rejects.toThrow("boom")
    }
  )
})

describe("packages", () => {
  it("POST builds a package: 400 on bad body, 201, 409 not_ready with details", async () => {
    let r = res()
    await buildPkg(req({ body: { link_id: "l_1" } }), r)
    expect(r.statusCode).toBe(400)
    lib.buildPackage.mockResolvedValueOnce({ id: "pkg_1" })
    r = res()
    await buildPkg(
      req({
        body: { link_id: "l_1", store_id: "s_1" },
        auth_context: { actor_type: "api-key", actor_id: "k" },
      }),
      r
    )
    expect(r.statusCode).toBe(201)
    expect(r.body).toEqual({ package: { id: "pkg_1" } })
    // any admin actor (not only a user) may build; an API key becomes an agent
    expect(lib.buildPackage.mock.calls[0][2]).toEqual({
      actor_type: "agent",
      actor_id: "k",
    })
    lib.buildPackage.mockRejectedValueOnce(
      new LaunchError("not_ready", 409, "not ready", {
        results: [{ ok: false }],
      })
    )
    r = res()
    await buildPkg(req({ body: { link_id: "l_1", store_id: "s_1" } }), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.results).toEqual([{ ok: false }])
  })

  it("GET lists with default paging and filters, validates the query", async () => {
    stores.listLaunchPackages.mockResolvedValue({ packages: [], count: 0 })
    let r = res()
    await listPackages(req({ query: { store_id: "s_1" } }), r)
    expect(stores.listLaunchPackages).toHaveBeenCalledWith(
      { store_id: "s_1" },
      { limit: 50, offset: 0 }
    )
    expect(r.body).toMatchObject({ limit: 50, offset: 0 })
    for (const query of [
      { limit: "0" },
      { limit: "101" },
      { offset: "-1" },
      { x: "1" },
      { link_id: "a b" },
    ]) {
      r = res()
      await listPackages(req({ query }), r)
      expect(r.statusCode).toBe(400)
    }
    stores.listLaunchPackages.mockRejectedValueOnce(
      new StoreLaunchError("x", 503 as any, "m")
    )
    r = res()
    await listPackages(req(), r)
    expect(r.statusCode).toBe(503)
  })

  it("GET :id 404s on a bad id, returns the package, maps errors", async () => {
    let r = res()
    await getPkg(req({ params: { id: "a b" } }), r)
    expect(r.statusCode).toBe(404)
    expect(lib.getPackage).not.toHaveBeenCalled()
    // the store is required (contract 12)
    r = res()
    await getPkg(req({ params: { id: "pkg_1" } }), r)
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe("store_required")
    expect(lib.getPackage).not.toHaveBeenCalled()
    lib.getPackage.mockResolvedValueOnce({ id: "pkg_1" })
    r = res()
    await getPkg(
      req({ params: { id: "pkg_1" }, query: { store_id: "s_1" } }),
      r
    )
    expect(r.body).toEqual({ package: { id: "pkg_1" } })
    expect(lib.getPackage.mock.calls[0].slice(1)).toEqual(["pkg_1", "s_1"])
    lib.getPackage.mockRejectedValueOnce(
      new LaunchError("package_not_found", 404, "package not found")
    )
    r = res()
    await getPkg(
      req({ params: { id: "pkg_2" }, query: { store_id: "s_1" } }),
      r
    )
    expect(r.statusCode).toBe(404)
    expect(r.body.code).toBe("package_not_found")
  })

  it("accept: bad id 404, strict body 400, result passed through", async () => {
    let r = res()
    await accept(
      req({ params: { id: "a b" }, body: { approval_id: "apr_1" } }),
      r
    )
    expect(r.statusCode).toBe(404)
    for (const body of [
      {},
      { approval_id: "apr_1", store_id: "s_1", x: 1 },
      { approval_id: "a b", store_id: "s_1" },
    ]) {
      r = res()
      await accept(req({ params: { id: "pkg_1" }, body }), r)
      expect(r.statusCode).toBe(400)
    }
    r = res()
    await accept(
      req({ params: { id: "pkg_1" }, body: { approval_id: "apr_1" } }),
      r
    )
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe("store_required")
    expect(lib.acceptLaunch).not.toHaveBeenCalled()
    lib.acceptLaunch.mockResolvedValueOnce({ state: 6 })
    r = res()
    await accept(
      req({
        params: { id: "pkg_1" },
        body: { approval_id: "apr_1", store_id: "s_1" },
      }),
      r
    )
    expect(r.body).toEqual({ state: 6 })
    expect(lib.acceptLaunch.mock.calls[0].slice(1, 3)).toEqual([
      "pkg_1",
      "apr_1",
    ])
    expect(lib.acceptLaunch.mock.calls[0][4]).toBe("s_1")
    lib.acceptLaunch.mockRejectedValueOnce(
      new LaunchError("approval_not_decided", 409, "m")
    )
    r = res()
    await accept(
      req({
        params: { id: "pkg_1" },
        body: { approval_id: "apr_1", store_id: "s_1" },
      }),
      r
    )
    expect(r.statusCode).toBe(409)
  })

  it("approvals: validates subject_type and expires_at, 201 on success", async () => {
    let r = res()
    await requestApproval(
      req({ params: { id: "a b" }, body: { subject_type: "launch" } }),
      r
    )
    expect(r.statusCode).toBe(404)
    for (const body of [
      {},
      { subject_type: "price" },
      { subject_type: "launch", expires_at: "tomorrow" },
      { subject_type: "launch", expires_at: "2026-12-12T10:00:00" },
      { subject_type: "launch", extra: 1 },
    ]) {
      r = res()
      await requestApproval(req({ params: { id: "pkg_1" }, body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(lib.requestPackageApproval).not.toHaveBeenCalled()
    lib.requestPackageApproval.mockResolvedValueOnce({ id: "apr_1" })
    r = res()
    await requestApproval(
      req({
        params: { id: "pkg_1" },
        body: {
          subject_type: "publication",
          store_id: "s_1",
          expires_at: "2027-01-01T00:00:00+01:00",
        },
      }),
      r
    )
    expect(r.statusCode).toBe(201)
    expect(r.body).toEqual({ approval: { id: "apr_1" } })
    const c = lib.requestPackageApproval.mock.calls[0]
    expect(c[1]).toBe("pkg_1")
    expect(c[2]).toBe("publication")
    expect(c[4]).toBe("2027-01-01T00:00:00+01:00")
    expect(c[5]).toBe("s_1")
    lib.requestPackageApproval.mockRejectedValueOnce(
      new LaunchError("expiry_too_far", 400, "m")
    )
    r = res()
    await requestApproval(
      req({
        params: { id: "pkg_1" },
        body: { subject_type: "launch", store_id: "s_1" },
      }),
      r
    )
    expect(r.statusCode).toBe(400)
    r = res()
    await requestApproval(
      req({ params: { id: "pkg_1" }, body: { subject_type: "launch" } }),
      r
    )
    expect(r.body.code).toBe("store_required")
  })

  it("accept and approvals refuse a deleted user's token (403) but let an API key through", async () => {
    users.listUsers.mockResolvedValue([])
    const accepted = {
      params: { id: "pkg_1" },
      body: { approval_id: "apr_1", store_id: "s_1" },
    }
    let r = res()
    await accept(req(accepted), r)
    expect(r.statusCode).toBe(403)
    r = res()
    await requestApproval(
      req({
        params: { id: "pkg_1" },
        body: { subject_type: "launch", store_id: "s_1" },
      }),
      r
    )
    expect(r.statusCode).toBe(403)
    expect(lib.acceptLaunch).not.toHaveBeenCalled()
    expect(lib.requestPackageApproval).not.toHaveBeenCalled()
    lib.acceptLaunch.mockResolvedValueOnce({ state: 6 })
    r = res()
    await accept(
      req({
        ...accepted,
        auth_context: { actor_type: "api-key", actor_id: "k" },
      }),
      r
    )
    expect(r.statusCode).toBe(200)
  })
})

describe("events", () => {
  it("list: filters, enums and paging", async () => {
    stores.listPublicationEvents.mockResolvedValue({ events: [], count: 0 })
    let r = res()
    await listEvents(
      req({ query: { status: "applied", kind: "publish", limit: "10" } }),
      r
    )
    expect(stores.listPublicationEvents).toHaveBeenCalledWith(
      { status: "applied", kind: "publish" },
      { limit: 10, offset: 0 }
    )
    for (const query of [
      { status: "nope" },
      { kind: "nope" },
      { limit: "x" },
      { stray: 1 },
    ]) {
      r = res()
      await listEvents(req({ query }), r)
      expect(r.statusCode).toBe(400)
    }
  })

  it("get: 404 on bad id and unknown event, 200 otherwise", async () => {
    let r = res()
    await getEvent(req({ params: { id: "a b" } }), r)
    expect(r.statusCode).toBe(404)
    r = res()
    await getEvent(req({ params: { id: "ev_1" } }), r)
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe("store_required")
    const q = { store_id: "s_1" }
    stores.getPublicationEvent.mockResolvedValueOnce(null)
    r = res()
    await getEvent(req({ params: { id: "ev_1" }, query: q }), r)
    expect(r.statusCode).toBe(404)
    // another store's event answers like an unknown one
    stores.getPublicationEvent.mockResolvedValueOnce({
      id: "ev_1",
      store_id: "s_2",
    })
    r = res()
    await getEvent(req({ params: { id: "ev_1" }, query: q }), r)
    expect(r.statusCode).toBe(404)
    stores.getPublicationEvent.mockResolvedValueOnce({
      id: "ev_1",
      store_id: "s_1",
    })
    r = res()
    await getEvent(req({ params: { id: "ev_1" }, query: q }), r)
    expect(r.body).toEqual({ event: { id: "ev_1", store_id: "s_1" } })
  })
})
