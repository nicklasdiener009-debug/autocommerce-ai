import AcEmail from "../../modules/notifications/providers/email/service"
import { mailOptionsFromEnv } from "../../modules/notifications/providers/email/options"
import {
  attemptDispatch,
  enqueueAndAttempt,
  MAX_ATTEMPTS,
  type DispatchDeps,
} from "../../modules/notifications/dispatch"
import { closedPort, startFakeSmtp, type SmtpBehaviour } from "./fault-server"

/**
 * AG-015-18: the REAL nodemailer transport against a scripted SMTP server.
 * Checks the fail-safe chain: provider error code (no provider text), the
 * dispatcher's retry/permanent decision, duplicates never send twice, and a
 * failing mail relay never throws into the order flow.
 */
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as any
const data = {
  cart_id: "cart_1",
  payment_session_id: "payses_1",
  payment_id: null,
  captured_at: null,
  amount: null,
  currency_code: null,
  source: "worker",
}
const provider = (port: number) =>
  new AcEmail(
    { logger },
    mailOptionsFromEnv({
      MAIL_TRANSPORT: "smtp",
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(port),
    })
  )
const sendVia = (p: AcEmail) =>
  p.send({
    to: "ops@example.com",
    channel: "email",
    template: "ops-payment-unreconciled",
    data,
  } as any)

let mode: SmtpBehaviour = "ok"
let smtp: Awaited<ReturnType<typeof startFakeSmtp>>
beforeAll(async () => {
  smtp = await startFakeSmtp(() => mode)
})
afterAll(() => smtp.stop())
beforeEach(() => {
  mode = "ok"
  smtp.state.accepted = 0
})

describe("SMTP relay faults through the real transport", () => {
  it("healthy relay: one message accepted", async () => {
    const r = await sendVia(provider(smtp.port))
    expect(r.id).toBeTruthy()
    expect(smtp.state.accepted).toBe(1)
  })

  it.each([
    [
      "greeting_421",
      /^ac-mail:(smtp_4xx|ECONNECTION|EPROTOCOL|ESOCKET|send_failed|ECONNRESET)$/,
    ],
    ["rcpt_550", /^ac-mail:smtp_5xx$/],
    ["rcpt_451", /^ac-mail:(smtp_4xx|EENVELOPE|send_failed)$/],
    ["drop_after_data", /^ac-mail:[A-Za-z0-9_]+$/],
  ] as const)(
    "%s: only a bare ac-mail code comes out, nothing accepted",
    async (m, re) => {
      mode = m
      const e = await sendVia(provider(smtp.port)).catch((x) => x)
      expect(e).toBeInstanceOf(Error)
      expect(e.message).toMatch(re)
      expect(e.message).not.toContain("ops@example.com")
      expect(smtp.state.accepted).toBe(0)
    },
    30_000
  )

  it("a refused connection is a retryable code, quickly", async () => {
    const port = await closedPort()
    const t = Date.now()
    const e = await sendVia(provider(port)).catch((x) => x)
    expect(e.message).toMatch(/^ac-mail:[A-Za-z0-9_]+$/)
    expect(e.message).not.toMatch(/smtp_5xx/)
    expect(Date.now() - t).toBeLessThan(5_000)
  })
})

/** Minimal in-memory dispatch store with the SQL's claim/lease rules. */
function store() {
  const row: any = {
    id: "d1",
    template: "ops-payment-unreconciled",
    subject_id: "s1",
    status: "pending",
    attempts: 0,
    next: 0,
  }
  let created = false
  return {
    row,
    api: {
      async ensureDispatch() {
        const was = created
        created = true
        return { id: "d1", created: !was }
      },
      async claim() {
        if (!["pending", "retry"].includes(row.status)) return null
        row.status = "sending"
        row.attempts += 1
        return { ...row }
      },
      async listDueIds() {
        return []
      },
      async markSent(_i: string, a: number, ext: string | null) {
        if (row.attempts !== a) return false
        Object.assign(row, { status: "sent", ext })
        return true
      },
      async markRetry(_i: string, a: number, reason: string, at: Date) {
        if (row.attempts !== a) return false
        Object.assign(row, { status: "retry", reason, at })
        return true
      },
      async markFinal(_i: string, a: number, status: string, reason: string) {
        if (row.attempts !== a) return false
        Object.assign(row, { status, reason })
        return true
      },
    },
  }
}
const deps = (p: AcEmail, s: ReturnType<typeof store>): DispatchDeps => ({
  store: s.api as any,
  prepare: async () => ({ kind: "ready", to: "ops@example.com", data }),
  send: async (i) => {
    const r = await p.send({
      to: i.to,
      channel: "email",
      template: i.template,
      data: i.data,
    } as any)
    return { external_id: r.id ?? null }
  },
  logger,
  now: () => 1_000,
})

describe("dispatcher over a faulty relay", () => {
  it("a permanent refusal fails once, never retried, never throws", async () => {
    mode = "rcpt_550"
    const s = store()
    const out = await enqueueAndAttempt(
      deps(provider(smtp.port), s),
      "ops-payment-unreconciled",
      "s1"
    )
    expect(out).toBe("failed")
    expect(s.row.status).toBe("failed")
  }, 30_000)

  it("a dropped connection schedules a retry with backoff; a later healthy relay sends exactly one mail", async () => {
    const s = store()
    const d = deps(provider(smtp.port), s)
    mode = "drop_after_data"
    expect(await enqueueAndAttempt(d, "ops-payment-unreconciled", "s1")).toBe(
      "retry"
    )
    expect(s.row.at.getTime()).toBeGreaterThan(1_000)
    mode = "ok"
    expect(await attemptDispatch(d, "d1")).toBe("sent")
    expect(smtp.state.accepted).toBe(1)
    // a duplicate order event after success sends nothing
    expect(await enqueueAndAttempt(d, "ops-payment-unreconciled", "s1")).toBe(
      "duplicate"
    )
    expect(smtp.state.accepted).toBe(1)
  }, 30_000)

  it("a relay that stays down ends in 'failed' after the attempt limit (an alert-worthy state), not an endless loop", async () => {
    const s = store()
    const d = deps(provider(await closedPort()), s)
    let last = await enqueueAndAttempt(d, "ops-payment-unreconciled", "s1")
    for (let i = 1; i < MAX_ATTEMPTS + 2 && last === "retry"; i++) {
      s.row.status = "retry"
      last = await attemptDispatch(d, "d1")
    }
    expect(last).toBe("failed")
    expect(s.row.attempts).toBe(MAX_ATTEMPTS)
    expect(logger.error.mock.calls.flat().join("\n")).toContain(
      "notification.failed"
    )
  }, 60_000)
})
