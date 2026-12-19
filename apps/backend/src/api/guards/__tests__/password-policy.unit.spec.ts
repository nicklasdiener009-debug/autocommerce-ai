import { passwordPolicy } from "../admin-auth"

function run(body: unknown, url = "/auth/user/emailpass/register") {
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  passwordPolicy({ body, originalUrl: url } as never, res, next)
  return { res, next }
}

describe("passwordPolicy middleware", () => {
  it("answers 400 weak_password without echoing the password", () => {
    const { res, next } = run({ email: "a@b.test", password: "hunter2" })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
    const body = JSON.stringify(res.json.mock.calls[0][0])
    expect(body).toContain("weak_password")
    expect(body).not.toContain("hunter2")
    expect(body).not.toContain("a@b.test")
  })

  it("refuses a missing body", () => {
    expect(run(undefined).res.status).toHaveBeenCalledWith(400)
  })

  it("passes a strong password", () => {
    const { next, res } = run({ email: "a@b.test", password: "k7#Qm2vL9pXz" })
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
  })

  it("leaves customer registration to Medusa's own rules", () => {
    const { next, res } = run(
      { email: "a@b.test", password: "x" },
      "/auth/customer/emailpass/register"
    )
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
  })
})
