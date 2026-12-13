/**
 * B153-01: the acknowledge route must await the admin check. requireUser
 * looks the user up (async on the 2c line, AG-015-08); an unawaited Promise is
 * truthy, so a deleted or disabled user's token would acknowledge the hold.
 */
const mockRequireUser = jest.fn()
const mockAck = jest.fn()

jest.mock("../../shared", () => {
  const actual = jest.requireActual("../../shared")
  return {
    ...actual,
    requireUser: (...a: unknown[]) => mockRequireUser(...a),
    deps: () => ({ ports: { offers: { acknowledgeStockHold: mockAck } } }),
  }
})

import { POST } from "../[id]/route"

const HOLD = "sshold_01ABCDEFGHJKMNPQRSTVWXYZ01"

function res() {
  const r: any = {}
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}

const req = () =>
  ({
    params: { id: HOLD },
    body: { decision: "acknowledge" },
    validatedBody: { decision: "acknowledge" },
  }) as any

beforeEach(() => {
  mockRequireUser.mockReset()
  mockAck.mockReset().mockResolvedValue({ id: HOLD, status: "acknowledged" })
})

it("a deleted or disabled user (async check refuses) acknowledges nothing", async () => {
  mockRequireUser.mockImplementation(async (_req: unknown, r: any) => {
    r.status(403).json({ code: "forbidden" })
    return undefined
  })
  const r = res()
  await POST(req(), r)
  expect(r.code).toBe(403)
  expect(mockAck).not.toHaveBeenCalled()
})

it("an existing admin user acknowledges the hold as the deciding actor", async () => {
  mockRequireUser.mockResolvedValue("user_01ABCDEFGHJKMNPQRSTVWXYZ0")
  const r = res()
  await POST(req(), r)
  expect(mockAck).toHaveBeenCalledWith(HOLD, "user_01ABCDEFGHJKMNPQRSTVWXYZ0")
  expect(r.body).toEqual({ hold: { id: HOLD, status: "acknowledged" } })
})
