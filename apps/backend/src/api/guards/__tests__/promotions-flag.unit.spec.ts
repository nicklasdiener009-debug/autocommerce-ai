import {
  bodyHasPromoCodes,
  refuseAdminPromotionWrites,
  refuseCartPromoCodes,
} from "../promotions-flag"
import { readFileSync } from "fs"
import { join } from "path"

function call(fn: any, body?: unknown) {
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  fn({ body } as any, res, next)
  return { res, next }
}

describe("promotions are off unless PROMOTIONS_ENABLED=true (B146-01, D-043)", () => {
  const saved = process.env.PROMOTIONS_ENABLED
  afterEach(() => {
    if (saved === undefined) delete process.env.PROMOTIONS_ENABLED
    else process.env.PROMOTIONS_ENABLED = saved
  })

  it("detects promo codes in any non-empty shape", () => {
    expect(bodyHasPromoCodes({ promo_codes: ["X"] })).toBe(true)
    expect(bodyHasPromoCodes({ promo_codes: "X" })).toBe(true)
    expect(bodyHasPromoCodes({ promo_codes: [] })).toBe(false)
    expect(bodyHasPromoCodes({ email: "a@b.c" })).toBe(false)
    expect(bodyHasPromoCodes(undefined)).toBe(false)
  })
  it("refuses promo codes on cart create/update by default", () => {
    delete process.env.PROMOTIONS_ENABLED
    const { res, next } = call(refuseCartPromoCodes, { promo_codes: ["X"] })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(409)
    expect(
      call(refuseCartPromoCodes, { email: "a@b.c" }).next
    ).toHaveBeenCalled()
  })
  it("only the exact value true enables; typos stay off", () => {
    for (const v of ["1", "TRUE", "yes", "", "false"]) {
      process.env.PROMOTIONS_ENABLED = v
      expect(call(refuseAdminPromotionWrites).next).not.toHaveBeenCalled()
    }
    process.env.PROMOTIONS_ENABLED = "true"
    expect(call(refuseAdminPromotionWrites).next).toHaveBeenCalled()
    expect(
      call(refuseCartPromoCodes, { promo_codes: ["X"] }).next
    ).toHaveBeenCalled()
  })
  it("refuses admin promotion and campaign writes by default", () => {
    delete process.env.PROMOTIONS_ENABLED
    const { res, next } = call(refuseAdminPromotionWrites)
    expect(next).not.toHaveBeenCalled()
    expect(res.json.mock.calls[0][0].code).toBe("promotions_disabled")
  })
  it("the guards are wired in middlewares.ts", () => {
    const s = readFileSync(join(__dirname, "../../middlewares.ts"), "utf8")
    expect(s).toMatch(/refuseCartPromoCodes/)
    expect(s).toMatch(/refuseAdminPromotionWrites/)
    for (const m of [
      "/admin/draft-orders/:id/edit/promotions",
      '"/admin/draft-orders"',
      "/admin/promotions",
      "/admin/campaigns",
      '"/store/carts"',
      '"/store/carts/:id"',
    ])
      expect(s).toContain(m)
  })
})
