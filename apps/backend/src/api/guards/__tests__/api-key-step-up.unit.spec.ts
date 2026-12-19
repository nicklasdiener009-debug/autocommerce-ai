import middlewares from "../../middlewares"
import { refuseCoreSecretApiKeyCreate } from "../api-key-step-up"

const resMock = () => {
  const res: any = {}
  res.status = jest.fn(() => res)
  res.json = jest.fn(() => res)
  return res
}

describe("IR-W2-268 M1 secret API key creation needs step-up", () => {
  it("refuses secret (and unknown) types on the core route, passes publishable", () => {
    for (const type of ["secret", undefined, "other"]) {
      const res = resMock()
      const next = jest.fn()
      refuseCoreSecretApiKeyCreate({ body: { title: "k", type } } as never, res, next)
      expect(next).not.toHaveBeenCalled()
      expect(res.status).toHaveBeenCalledWith(403)
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: "secret_key_needs_step_up" })
      )
    }
    const res = resMock()
    const next = jest.fn()
    refuseCoreSecretApiKeyCreate(
      { body: { title: "k", type: "publishable" } } as never,
      res,
      next
    )
    expect(next).toHaveBeenCalled()
    expect(res.status).not.toHaveBeenCalled()
  })

  it("is wired on POST /admin/api-keys only", () => {
    const routes = (middlewares as any).routes as any[]
    const hits = routes.filter((r) =>
      (r.middlewares ?? []).includes(refuseCoreSecretApiKeyCreate)
    )
    expect(hits.map((r) => [r.matcher, r.methods ?? r.method])).toEqual([
      ["/admin/api-keys", ["POST"]],
    ])
  })
})
