import http from "node:http"
import { randomBytes } from "node:crypto"

/**
 * FIXTURE, not Stripe. A tiny local stand-in for the three Stripe API calls
 * the provider makes (create, retrieve, expire Checkout Sessions), so the
 * integration tests exercise our code paths through the real `stripe` SDK.
 * Real Stripe test mode is covered by the CI E2E job (T-002-03).
 */

export type FixtureSession = {
  id: string
  object: "checkout.session"
  mode: "payment"
  status: "open" | "complete" | "expired"
  payment_status: "unpaid" | "paid" | "no_payment_required"
  currency: string
  amount_total: number
  livemode: boolean
  metadata: Record<string, string>
  client_reference_id: string | null
  customer_email: string | null
  locale: string | null
  success_url: string
  cancel_url: string
  expires_at: number
  created: number
  url: string | null
  payment_intent: string | null
}

export type FixtureCall = {
  method: string
  path: string
  idempotencyKey?: string
}

/** Parses Stripe's form encoding (a[b][0][c]=v) into nested objects. */
function parseForm(body: string): Record<string, any> {
  const out: Record<string, any> = {}
  for (const [rawKey, value] of new URLSearchParams(body)) {
    const keys = rawKey.replace(/\]/g, "").split("[")
    let node: any = out
    keys.forEach((k, i) => {
      if (i === keys.length - 1) {
        node[k] = value
      } else {
        node[k] = node[k] ?? (/^\d+$/.test(keys[i + 1]) ? [] : {})
        node = node[k]
      }
    })
  }
  return out
}

export class StripeFixtureServer {
  readonly sessions = new Map<string, FixtureSession>()
  readonly paymentIntents = new Map<
    string,
    { id: string; object: "payment_intent"; status: string; created: number }
  >()
  readonly calls: FixtureCall[] = []
  /** Number of upcoming Checkout Session creates to reject with a 400. */
  failCreates = 0
  /** Runs once before the next create answers (e.g. a racing cart edit). */
  beforeNextCreate: (() => Promise<void>) | null = null
  private readonly idempotent = new Map<string, string>()
  private server?: http.Server

  async start(port: number) {
    this.server = http.createServer((req, res) => this.handle(req, res))
    await new Promise<void>((resolve) =>
      this.server!.listen(port, "127.0.0.1", resolve)
    )
  }

  async stop() {
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve()
    )
  }

  reset() {
    this.sessions.clear()
    this.paymentIntents.clear()
    this.calls.length = 0
    this.idempotent.clear()
    this.failCreates = 0
    this.beforeNextCreate = null
  }

  /** Simulates the customer paying on the hosted page. */
  markPaid(id: string) {
    const s = this.mustGet(id)
    const pi = `pi_test_${randomBytes(8).toString("hex")}`
    this.paymentIntents.set(pi, {
      id: pi,
      object: "payment_intent",
      status: "succeeded",
      created: Math.floor(Date.now() / 1000),
    })
    Object.assign(s, {
      status: "complete",
      payment_status: "paid",
      payment_intent: pi,
    })
    return s
  }

  /** Simulates an async method (e.g. SEPA) that later fails. */
  markAsyncFailed(id: string) {
    const s = this.mustGet(id)
    const pi = `pi_test_${randomBytes(8).toString("hex")}`
    this.paymentIntents.set(pi, {
      id: pi,
      object: "payment_intent",
      status: "requires_payment_method",
      created: Math.floor(Date.now() / 1000),
    })
    Object.assign(s, {
      status: "complete",
      payment_status: "unpaid",
      payment_intent: pi,
    })
    return s
  }

  markExpired(id: string) {
    Object.assign(this.mustGet(id), { status: "expired" })
  }

  mustGet(id: string) {
    const s = this.sessions.get(id)
    if (!s) {
      throw new Error(`fixture: no session ${id}`)
    }
    return s
  }

  private send(res: http.ServerResponse, status: number, body: unknown) {
    res.writeHead(status, {
      "content-type": "application/json",
      "request-id": "req_fixture",
    })
    res.end(JSON.stringify(body))
  }

  private error(res: http.ServerResponse, status: number, message: string) {
    this.send(res, status, {
      error: { type: "invalid_request_error", message },
    })
  }

  private expand(session: FixtureSession, expand: string[]) {
    if (expand.includes("payment_intent") && session.payment_intent) {
      return {
        ...session,
        payment_intent: this.paymentIntents.get(session.payment_intent) ?? null,
      }
    }
    return session
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      const idempotencyKey = req.headers["idempotency-key"] as
        string | undefined
      this.calls.push({
        method: req.method ?? "",
        path: url.pathname,
        idempotencyKey,
      })
      if (
        !String(req.headers.authorization ?? "").startsWith("Bearer sk_test_")
      ) {
        return this.error(res, 401, "fixture: test key required")
      }
      const q = parseForm(url.search.replace(/^\?/, ""))
      const b = parseForm(body)
      const asList = (v: unknown) =>
        Array.isArray(v) ? v : v ? Object.values(v as object) : []
      const expand = [...asList(q.expand), ...asList(b.expand)].map(String)

      if (
        req.method === "POST" &&
        url.pathname === "/v1/checkout/sessions" &&
        this.beforeNextCreate
      ) {
        const hook = this.beforeNextCreate
        this.beforeNextCreate = null
        // Replays this request after the hook (a race inside checkout start).
        hook().then(
          () => this.handleBody(req, res, url, body, idempotencyKey, expand),
          () => this.handleBody(req, res, url, body, idempotencyKey, expand)
        )
        return
      }
      this.handleBody(req, res, url, body, idempotencyKey, expand)
    })
  }

  private handleBody(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    body: string,
    idempotencyKey: string | undefined,
    expand: string[]
  ) {
    {
      if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
        if (this.failCreates > 0) {
          this.failCreates -= 1
          return this.error(res, 400, "fixture: create rejected")
        }
        if (idempotencyKey && this.idempotent.has(idempotencyKey)) {
          return this.send(
            res,
            200,
            this.sessions.get(this.idempotent.get(idempotencyKey)!)
          )
        }
        const p = parseForm(body)
        const item = p.line_items?.[0]
        const amount =
          Number(item?.price_data?.unit_amount) * Number(item?.quantity ?? 1)
        const id = `cs_test_${randomBytes(12).toString("hex")}`
        const session: FixtureSession = {
          id,
          object: "checkout.session",
          mode: p.mode,
          status: "open",
          payment_status: "unpaid",
          currency: p.currency,
          amount_total: amount,
          livemode: false,
          metadata: p.metadata ?? {},
          client_reference_id: p.client_reference_id ?? null,
          customer_email: p.customer_email ?? null,
          locale: p.locale ?? null,
          success_url: p.success_url,
          cancel_url: p.cancel_url,
          expires_at: Number(p.expires_at),
          created: Math.floor(Date.now() / 1000),
          url: `https://checkout.stripe.fixture/c/pay/${id}`,
          payment_intent: null,
        }
        this.sessions.set(id, session)
        if (idempotencyKey) {
          this.idempotent.set(idempotencyKey, id)
        }
        return this.send(res, 200, session)
      }

      const m =
        /^\/v1\/checkout\/sessions\/(cs_[A-Za-z0-9_]+)(\/expire)?$/.exec(
          url.pathname
        )
      if (m) {
        const session = this.sessions.get(m[1])
        if (!session) {
          return this.error(res, 404, "No such checkout.session")
        }
        if (req.method === "GET" && !m[2]) {
          return this.send(res, 200, this.expand(session, expand))
        }
        if (req.method === "POST" && m[2]) {
          if (session.status !== "open") {
            return this.error(res, 400, "Only open sessions can be expired")
          }
          session.status = "expired"
          return this.send(res, 200, session)
        }
      }
      return this.error(
        res,
        404,
        `fixture: unhandled ${req.method} ${url.pathname}`
      )
    }
  }
}
