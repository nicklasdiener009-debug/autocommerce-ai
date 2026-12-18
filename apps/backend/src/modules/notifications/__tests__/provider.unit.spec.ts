import AcEmail, { errorCode, smtpTlsAllowed } from "../providers/email/service"
import {
  failNextSends,
  memoryOutbox,
  resetOutbox,
} from "../providers/email/memory-outbox"
import { mailOptionsFromEnv } from "../providers/email/options"

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as any
const data = {
  locale: "nl-NL",
  display_id: 7,
  currency_code: "eur",
  items: [
    {
      title: "Mok",
      variant_title: null,
      quantity: 1,
      unit_price: 10,
      total: 10,
    },
  ],
  subtotal: 10,
  shipping_total: 0,
  tax_total: 1.74,
  total: 10,
}

describe("ac-email provider", () => {
  beforeEach(() => resetOutbox())

  it("memory transport renders and stores the message", async () => {
    const p = new AcEmail(
      { logger },
      mailOptionsFromEnv({ MAIL_TRANSPORT: "memory" })
    )
    const res = await p.send({
      to: "guest@example.com",
      channel: "email",
      template: "order-confirmation",
      data,
    } as any)
    expect(res.id).toMatch(/@memory\.invalid>$/)
    expect(memoryOutbox).toHaveLength(1)
    expect(memoryOutbox[0].subject).toBe(
      "[TEST] Bevestiging van je bestelling #7"
    )
    expect(memoryOutbox[0].from).toContain("example.invalid")
  })

  it("injected failures surface as ac-mail codes only", async () => {
    const p = new AcEmail(
      { logger },
      mailOptionsFromEnv({ MAIL_TRANSPORT: "memory" })
    )
    failNextSends(1, "ECONNREFUSED")
    await expect(
      p.send({
        to: "guest@example.com",
        channel: "email",
        template: "order-confirmation",
        data,
      } as any)
    ).rejects.toThrow(/^ac-mail:ECONNREFUSED$/)
  })

  it("SMTP to a closed port fails with a code, not the provider message", async () => {
    const p = new AcEmail(
      { logger },
      mailOptionsFromEnv({
        MAIL_TRANSPORT: "smtp",
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: "1",
      })
    )
    await expect(
      p.send({
        to: "guest@example.com",
        channel: "email",
        template: "order-confirmation",
        data,
      } as any)
    ).rejects.toThrow(/^ac-mail:[A-Za-z0-9_]+$/)
  })

  it("noop is the default and sends nothing", async () => {
    const opts = mailOptionsFromEnv({})
    expect(opts.transport).toBe("noop")
    const p = new AcEmail({ logger }, opts)
    expect(
      (
        await p.send({
          to: "guest@example.com",
          channel: "email",
          template: "order-confirmation",
          data,
        } as any)
      ).id
    ).toMatch(/^noop:/)
    expect(memoryOutbox).toHaveLength(0)
  })

  it("maps SMTP replies to permanent and temporary codes", () => {
    expect(
      errorCode({ responseCode: 550, message: "550 guest@example.com" })
    ).toBe("smtp_5xx")
    expect(errorCode({ responseCode: 451 })).toBe("smtp_4xx")
    expect(errorCode({ code: "ECONNREFUSED" })).toBe("ECONNREFUSED")
    expect(errorCode(new Error("x"))).toBe("send_failed")
  })

  it("refuses the memory transport outside tests", () => {
    const prev = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    try {
      expect(() => AcEmail.validateOptions({ transport: "memory" })).toThrow()
    } finally {
      process.env.NODE_ENV = prev
    }
    expect(() =>
      AcEmail.validateOptions({
        transport: "smtp",
        smtp: { host: "mailpit", port: 1025, secure: false, requireTLS: false },
      })
    ).not.toThrow()
  })

  it("refuses plaintext SMTP to anything but the local catcher (S3-07)", () => {
    const opts = (env: Record<string, string>) =>
      mailOptionsFromEnv({ MAIL_TRANSPORT: "smtp", ...env }) as any
    expect(() =>
      AcEmail.validateOptions(opts({ SMTP_HOST: "mailpit" }))
    ).not.toThrow()
    expect(() =>
      AcEmail.validateOptions(opts({ SMTP_HOST: "127.0.0.1" }))
    ).not.toThrow()
    expect(() =>
      AcEmail.validateOptions(opts({ SMTP_HOST: "smtp-relay.example.com" }))
    ).toThrow(/SMTP_SECURE|SMTP_REQUIRE_TLS/)
    expect(() =>
      AcEmail.validateOptions(
        opts({ SMTP_HOST: "smtp-relay.example.com", SMTP_REQUIRE_TLS: "true" })
      )
    ).not.toThrow()
    expect(() =>
      AcEmail.validateOptions(
        opts({
          SMTP_HOST: "smtp-relay.example.com",
          SMTP_SECURE: "true",
          SMTP_PORT: "465",
        })
      )
    ).not.toThrow()
    expect(smtpTlsAllowed("MailPit ", false, false)).toBe(true)
    expect(smtpTlsAllowed("mailpit.example.com", false, false)).toBe(false)
  })
})

describe("ac-email provider without data", () => {
  it("an unknown template with no data fails with the unknown_template code and sends nothing", async () => {
    resetOutbox()
    const p = new AcEmail(
      { logger },
      mailOptionsFromEnv({ MAIL_TRANSPORT: "memory" })
    )
    await expect(
      p.send({ to: "g@example.com", channel: "email", template: "nope" } as any)
    ).rejects.toThrow("ac-mail:unknown_template")
    expect(memoryOutbox).toHaveLength(0)
  })
  it("an ops alert needs no data to render", async () => {
    resetOutbox()
    const p = new AcEmail(
      { logger },
      mailOptionsFromEnv({ MAIL_TRANSPORT: "memory" })
    )
    await p.send({
      to: "o@example.com",
      channel: "email",
      template: "ops-alert",
    } as any)
    expect(memoryOutbox).toHaveLength(1)
    expect(memoryOutbox[0].subject).toBe("[TEST] Alert :")
  })
})
