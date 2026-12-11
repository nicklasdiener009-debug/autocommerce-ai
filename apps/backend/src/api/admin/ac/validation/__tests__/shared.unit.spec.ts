import { requireRunner, requireUser } from "../shared"

/** Who may start a run and who may state something as a person. */

const call = async (
  guard: typeof requireRunner | typeof requireUser,
  auth_context: unknown,
  users: string[] = ["user_1"]
) => {
  const req = {
    auth_context,
    scope: {
      resolve: () => ({
        listUsers: async ({ id }: { id: string }) =>
          users.filter((u) => u === id).map((u) => ({ id: u })),
      }),
    },
  }
  let status: number | null = null
  const res = {
    status: (s: number) => {
      status = s
      return { json: () => undefined }
    },
  }
  return { value: await guard(req as never, res as never), status }
}
const user = { actor_type: "user", actor_id: "user_1" }
const key = { actor_type: "api-key", actor_id: "apk_1" }

describe("validation route guards", () => {
  it("lets an existing admin and an API key start runs", async () => {
    expect(await call(requireRunner, user)).toEqual({
      value: { actor_type: "admin", actor_id: "user_1" },
      status: null,
    })
    expect((await call(requireRunner, key)).value).toEqual({
      actor_type: "agent",
      actor_id: "apk_1",
    })
  })
  it("refuses a deleted admin", async () => {
    for (const guard of [requireRunner, requireUser])
      expect(await call(guard, user, [])).toEqual({
        value: undefined,
        status: 403,
      })
  })
  it("refuses an API key where a person is needed", async () => {
    expect((await call(requireUser, key)).status).toBe(403)
  })
})
