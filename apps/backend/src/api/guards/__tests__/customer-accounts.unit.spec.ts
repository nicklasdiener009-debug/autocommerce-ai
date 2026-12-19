import {
  CUSTOMER_ACCOUNT_PATHS,
  customerAccountsEnabled,
  refuseCustomerAccounts,
} from "../customer-accounts"

/** B182-01: guest checkout only (D-016), customer accounts stay closed. */

function run() {
  const res: any = { statusCode: 0, body: undefined }
  res.status = jest.fn((c: number) => ((res.statusCode = c), res))
  res.json = jest.fn((b: unknown) => ((res.body = b), res))
  const next = jest.fn()
  refuseCustomerAccounts({} as any, res, next)
  return { res, next }
}

describe("refuseCustomerAccounts", () => {
  const prev = process.env.CUSTOMER_ACCOUNTS_ENABLED
  afterEach(() => {
    if (prev === undefined) delete process.env.CUSTOMER_ACCOUNTS_ENABLED
    else process.env.CUSTOMER_ACCOUNTS_ENABLED = prev
  })

  it("covers customer auth and customer routes, never admin auth", () => {
    expect(CUSTOMER_ACCOUNT_PATHS).toEqual([
      "/auth/customer/*",
      "/store/customers",
      "/store/customers/*",
    ])
    expect(CUSTOMER_ACCOUNT_PATHS.some((p) => p.startsWith("/auth/user"))).toBe(
      false
    )
  })

  it.each([undefined, "", "1", "TRUE", "yes", " true"])(
    "answers a plain 404 when the switch is %p",
    (v) => {
      if (v === undefined) delete process.env.CUSTOMER_ACCOUNTS_ENABLED
      else process.env.CUSTOMER_ACCOUNTS_ENABLED = v
      const { res, next } = run()
      expect(next).not.toHaveBeenCalled()
      expect(res.statusCode).toBe(404)
      expect(res.body).toEqual({ type: "not_found", message: "Not found" })
    }
  )

  it("passes through only when the switch is exactly true", () => {
    process.env.CUSTOMER_ACCOUNTS_ENABLED = "true"
    expect(customerAccountsEnabled()).toBe(true)
    const { res, next } = run()
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
  })
})
