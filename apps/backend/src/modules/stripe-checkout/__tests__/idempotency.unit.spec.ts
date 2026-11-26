import StripeCheckoutProviderService from "../service"

/**
 * Security review B-05: the Checkout Session idempotency key must be unique
 * per update, so an amount going A -> B -> A never replays the first (already
 * expired) Checkout Session.
 */

const SESSION_ID = "payses_01JTESTTESTTESTTESTTESTTEST"
const ORDER_REF = "AbCdEfGhIjKlMnOpQrStUv"

function fakeStripe() {
  const keys: string[] = []
  let n = 0
  const stripe = {
    checkout: {
      sessions: {
        create: async (_params: unknown, opts: { idempotencyKey: string }) => {
          keys.push(opts.idempotencyKey)
          n += 1
          return {
            id: `cs_test_${n}`,
            url: `https://checkout.example/${n}`,
            livemode: false,
            expires_at: 0,
          }
        },
        retrieve: async (id: string) => ({ id, status: "open" }),
        expire: async (id: string) => ({ id, status: "expired" }),
      },
    },
  }
  return { stripe, keys }
}

class TestProvider extends StripeCheckoutProviderService {
  constructor(private readonly fake: unknown) {
    super(
      { logger: { info() {}, warn() {}, error() {}, debug() {} } as never },
      { storefrontUrl: "http://localhost:8000" } as never
    )
  }
  protected client() {
    return this.fake as never
  }
}

describe("updatePayment idempotency (B-05)", () => {
  it("uses a distinct key for A -> B -> A", async () => {
    const { stripe, keys } = fakeStripe()
    const provider = new TestProvider(stripe)
    let data: Record<string, unknown> = {
      session_id: SESSION_ID,
      order_ref: ORDER_REF,
      locale: "nl",
      checkout_session_id: "cs_test_0",
      amount_cents: 1000,
    }
    for (const amount of [20, 10]) {
      const out = await provider.updatePayment({
        amount,
        currency_code: "eur",
        data,
      } as never)
      data = out.data as Record<string, unknown>
    }
    expect(keys).toEqual([
      `ac-checkout:${SESSION_ID}:2000:r1`,
      `ac-checkout:${SESSION_ID}:1000:r2`,
    ])
    expect(keys).not.toContain(`ac-checkout:${SESSION_ID}:1000`)
    expect(data.revision).toBe(2)
  })

  it("keeps the session when the amount is unchanged", async () => {
    const { stripe, keys } = fakeStripe()
    const provider = new TestProvider(stripe)
    const data = {
      session_id: SESSION_ID,
      order_ref: ORDER_REF,
      locale: "nl",
      checkout_session_id: "cs_test_0",
      amount_cents: 1000,
    }
    const out = await provider.updatePayment({
      amount: 10,
      currency_code: "eur",
      data,
    } as never)
    expect(out.data).toBe(data)
    expect(keys).toEqual([])
  })
})
