import { POST } from "../consent/unsubscribe/route"
import { unsubscribeFlow } from "../../../../../workflows/marketing-ops/flows"
import {
  signUnsubscribeToken,
  verifyUnsubscribeToken,
} from "../../../../../lib/marketing-ops/unsubscribe-link"

jest.mock("../../../../../workflows/marketing-ops/flows", () => ({
  unsubscribeFlow: jest.fn(),
}))

const SUBJECT = `msub_${"a".repeat(64)}`
const KEY = "k".repeat(40)

function call(query: Record<string, string>, channels: string[] = ["sc_A"]) {
  const res: any = { statusCode: 0, body: undefined }
  res.status = (c: number) => ((res.statusCode = c), res)
  res.json = (b: unknown) => ((res.body = b), res)
  const req: any = {
    query,
    scope: {},
    publishable_key_context: { sales_channel_ids: channels },
  }
  return POST(req, res).then(() => res)
}

describe("one-click unsubscribe", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.MARKETING_CONSENT_HASH_KEY = KEY
  })
  afterAll(() => {
    delete process.env.MARKETING_CONSENT_HASH_KEY
  })

  it("token round-trips and binds store and subject", () => {
    const t = signUnsubscribeToken("sc_A", SUBJECT)!
    expect(verifyUnsubscribeToken("sc_A", SUBJECT, t)).toBe(true)
    expect(verifyUnsubscribeToken("sc_B", SUBJECT, t)).toBe(false)
    expect(verifyUnsubscribeToken("sc_A", SUBJECT, "x".repeat(43))).toBe(false)
    expect(verifyUnsubscribeToken("sc_A", SUBJECT, undefined)).toBe(false)
  })

  it("unsubscribes through the existing flow with a valid token", async () => {
    ;(unsubscribeFlow as jest.Mock).mockResolvedValue({})
    const token = signUnsubscribeToken("sc_A", SUBJECT)!
    const res = await call({ store_id: "sc_A", subject_key: SUBJECT, token })
    expect(res.statusCode).toBe(200)
    expect(unsubscribeFlow).toHaveBeenCalledWith(
      expect.objectContaining({ store_id: "sc_A" }),
      { subject_key: SUBJECT, source: "unsubscribe_link" }
    )
  })

  it("answers the same 400 for bad token, wrong store channel or bad shape", async () => {
    const token = signUnsubscribeToken("sc_A", SUBJECT)!
    const bad = [
      await call({
        store_id: "sc_A",
        subject_key: SUBJECT,
        token: "y".repeat(43),
      }),
      await call({ store_id: "sc_A", subject_key: SUBJECT, token }, ["sc_Z"]),
      await call({ store_id: "sc_A", subject_key: "nope", token }),
    ]
    for (const r of bad) {
      expect(r.statusCode).toBe(400)
      expect(r.body.code).toBe("unsubscribe_failed")
    }
    expect(unsubscribeFlow).not.toHaveBeenCalled()
  })
})
