import { liveAdminActor, refuseDeletedUser } from "../live-actor"

function setup(auth: unknown, users: Array<{ id: string }>) {
  const listUsers = jest.fn(async () => users)
  const req = {
    auth_context: auth,
    scope: { resolve: () => ({ listUsers }) },
  } as never
  const res = {
    code: 0,
    body: undefined as unknown,
    status(c: number) {
      this.code = c
      return this
    },
    json(b: unknown) {
      this.body = b
      return this
    },
  }
  return { req, res: res as never, raw: res, listUsers }
}

describe("liveAdminActor", () => {
  it("answers 403 for a deleted user and does not call next", async () => {
    const t = setup({ actor_type: "user", actor_id: "user_gone" }, [])
    const next = jest.fn()
    await liveAdminActor(t.req, t.res, next)
    expect(t.raw.code).toBe(403)
    expect(next).not.toHaveBeenCalled()
  })

  it("lets a live user and an API key through", async () => {
    const live = setup({ actor_type: "user", actor_id: "user_1" }, [
      { id: "user_1" },
    ])
    const n1 = jest.fn()
    await liveAdminActor(live.req, live.res, n1)
    expect(n1).toHaveBeenCalledWith()
    const key = setup({ actor_type: "api-key", actor_id: "apk_1" }, [])
    const n2 = jest.fn()
    await liveAdminActor(key.req, key.res, n2)
    expect(n2).toHaveBeenCalledWith()
    expect(key.listUsers).not.toHaveBeenCalled()
  })

  it("fails closed with 401 when auth_context is missing", async () => {
    const t = setup(undefined, [])
    const next = jest.fn()
    await liveAdminActor(t.req, t.res, next)
    expect(t.raw.code).toBe(401)
    expect(next).not.toHaveBeenCalled()
  })

  it("looks the user up once per request, even when a route checks again", async () => {
    const t = setup({ actor_type: "user", actor_id: "user_1" }, [
      { id: "user_1" },
    ])
    await liveAdminActor(t.req, t.res, jest.fn())
    expect(await refuseDeletedUser(t.req, t.res)).toBe(true)
    expect(t.listUsers).toHaveBeenCalledTimes(1)
  })
})
