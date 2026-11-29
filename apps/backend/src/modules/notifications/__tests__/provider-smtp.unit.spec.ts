import AcEmail from "../providers/email/service"
import { mailOptionsFromEnv } from "../providers/email/options"
import {
  failNextSends,
  memoryOutbox,
  resetOutbox,
} from "../providers/email/memory-outbox"
import { render } from "../templates"

/**
 * R-032 (PROMPT-004 AG-004-02): SMTP outcomes the dispatcher depends on.
 * nodemailer's transporter is replaced after construction, so nothing
 * connects anywhere. A rejected recipient must surface as the permanent
 * `smtp_5xx` code (not retried), anything else as a code without the
 * provider's message.
 */

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as any
const opsData = {
  cart_id: "cart_1",
  payment_session_id: "payses_1",
  payment_id: null,
  captured_at: null,
  amount: null,
  currency_code: null,
  source: "worker",
}

function smtp(
  sendMail: (m: any) => Promise<any>,
  env: Record<string, string> = {}
) {
  const p = new AcEmail(
    { logger },
    mailOptionsFromEnv({
      MAIL_TRANSPORT: "smtp",
      SMTP_HOST: "127.0.0.1",
      ...env,
    })
  )
  const sent: any[] = []
  ;(p as any).transporter_ = {
    sendMail: async (m: any) => {
      sent.push(m)
      return sendMail(m)
    },
  }
  return { p, sent }
}

const send = (p: AcEmail, over: Record<string, unknown> = {}) =>
  p.send({
    to: "ops@example.com",
    channel: "email",
    template: "ops-payment-unreconciled",
    data: opsData,
    ...over,
  } as any)

describe("ac-email SMTP outcomes", () => {
  it("returns the relay's message id", async () => {
    const { p, sent } = smtp(async () => ({
      messageId: "<abc@relay>",
      rejected: [],
    }))
    expect(await send(p)).toEqual({ id: "<abc@relay>" })
    expect(sent[0]).toMatchObject({
      to: "ops@example.com",
      subject: "[TEST] Payment captured without an order",
    })
  })

  it("a relay reply without a message id records none", async () => {
    const { p } = smtp(async () => ({ messageId: 42 }))
    expect(await send(p)).toEqual({ id: undefined })
  })

  it("a rejected recipient is the permanent smtp_5xx code", async () => {
    const { p } = smtp(async () => ({
      messageId: "<x>",
      rejected: ["ops@example.com"],
    }))
    await expect(send(p)).rejects.toThrow(/^ac-mail:smtp_5xx$/)
  })

  it("a transport error never leaks the provider message", async () => {
    const { p } = smtp(async () => {
      throw Object.assign(new Error("connect ECONNREFUSED ops@example.com"), {
        code: "ECONNREFUSED",
      })
    })
    const err = await send(p).catch((e) => e)
    expect(err.message).toMatch(/^ac-mail:/)
    expect(err.message).not.toContain("example.com")
  })

  it("an explicit sender overrides the default From", async () => {
    const { p, sent } = smtp(async () => ({ messageId: "<x>" }))
    await send(p, { from: "Shop <shop@example.com>" })
    expect(sent[0].from).toBe("Shop <shop@example.com>")
  })

  it("an unknown template fails before anything is sent", async () => {
    const { p, sent } = smtp(async () => ({ messageId: "<x>" }))
    await expect(send(p, { template: "marketing" })).rejects.toThrow(
      "ac-mail:unknown_template"
    )
    expect(sent).toEqual([])
  })

  it("SMTP credentials are passed only when a user is configured", () => {
    const withUser = new AcEmail(
      { logger },
      mailOptionsFromEnv({
        MAIL_TRANSPORT: "smtp",
        SMTP_HOST: "127.0.0.1",
        SMTP_USER: "u",
        SMTP_PASSWORD: "p",
      })
    )
    expect((withUser as any).transporter_.options.auth).toEqual({
      user: "u",
      pass: "p",
    })
    const anon = new AcEmail(
      { logger },
      mailOptionsFromEnv({ MAIL_TRANSPORT: "smtp" })
    )
    expect((anon as any).transporter_.options.auth).toBeUndefined()
    expect((anon as any).transporter_.options.host).toBe("127.0.0.1")
  })
})

describe("ac-email option validation", () => {
  it.each([undefined, "", "sendgrid"])("refuses transport %p", (transport) => {
    expect(() => AcEmail.validateOptions({ transport })).toThrow(
      /transport must be/
    )
  })

  it("refuses smtp without a host", () => {
    expect(() =>
      AcEmail.validateOptions({ transport: "smtp", smtp: {} })
    ).toThrow(/SMTP_HOST is required/)
    expect(() => AcEmail.validateOptions({ transport: "smtp" })).toThrow(
      /SMTP_HOST is required/
    )
  })
})

describe("memory transport and templates", () => {
  beforeEach(() => resetOutbox())

  it("injected failures default to ECONNREFUSED", async () => {
    const p = new AcEmail(
      { logger },
      mailOptionsFromEnv({ MAIL_TRANSPORT: "memory" })
    )
    failNextSends(1)
    await expect(send(p)).rejects.toThrow("ac-mail:ECONNREFUSED")
    expect(memoryOutbox).toHaveLength(0)
  })

  it("the operator alert prints n/a for unknown values and keeps the TEST label", () => {
    const r = render("ops-payment-unreconciled", opsData, {
      envLabel: "\n",
      supportContact: "x",
    })
    expect(r.subject).toBe("[TEST] Payment captured without an order")
    expect(r.text).toContain("payment_id: n/a")
    expect(r.text).toContain("captured_at: n/a")
    expect(r.text).toMatch(/^amount: n\/a$/m)
  })

  it("an unknown locale falls back to Dutch copy", () => {
    const r = render(
      "order-confirmation",
      {
        locale: "fr-FR",
        display_id: 1,
        currency_code: "eur",
        items: [],
        subtotal: 0,
        shipping_total: 0,
        tax_total: 0,
        total: 0,
      },
      { envLabel: "TEST", supportContact: "x" }
    )
    expect(r.subject).toBe("[TEST] Bevestiging van je bestelling #1")
  })
})
