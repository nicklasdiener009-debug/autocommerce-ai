import http from "node:http"
import { randomBytes } from "node:crypto"

/**
 * FIXTURE, not Stripe. A tiny local stand-in for the Stripe API calls our
 * code makes (create, retrieve, expire Checkout Sessions; create and list
 * Refunds), so the integration tests exercise our code paths through the
 * real `stripe` SDK. Real Stripe test mode is covered by the CI E2E job
 * (T-002-03). stripe-mock was evaluated and not used (AG-015-35): it is
 * stateless, so idempotent replays, refund lookups by metadata and refund
 * capacity cannot be checked against it.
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

export type FixtureRefund = {
  id: string
  object: "refund"
  amount: number
  currency: string
  status: "pending" | "succeeded" | "failed" | "canceled"
  payment_intent: string
  metadata: Record<string, string>
  created: number
  /** Set when the refund failed (B167-02), as Stripe's Refund object. */
  failure_reason?: string | null
}

/** How the next refund creates answer (AG-015-35). */
export type RefundMode =
  | { kind: "ok" }
  /** Stripe makes the refund, but every answer is lost (connection reset). */
  | { kind: "drop_after_create" }
  /** A definite refusal (HTTP 400, invalid_request_error with this code). */
  | { kind: "refuse"; code: string }
  /** Stripe accepts the refund but it stays `pending` (B167-02). */
  | { kind: "pending" }

type FixturePaymentIntent = {
  id: string
  object: "payment_intent"
  status: string
  created: number
  amount: number
  currency: string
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
  readonly paymentIntents = new Map<string, FixturePaymentIntent>()
  readonly refunds = new Map<string, FixtureRefund>()
  refundMode: RefundMode = { kind: "ok" }
  private readonly refundIdempotent = new Map<string, string>()
  readonly calls: FixtureCall[] = []
  /** Number of upcoming Checkout Session creates to reject with a 400. */
  failCreates = 0
  /** Runs once before the next create answers (e.g. a racing cart edit). */
  beforeNextCreate: (() => Promise<void>) | null = null
  /** Runs once before the next session retrieve answers (e.g. slow Stripe). */
  beforeNextRetrieve: (() => Promise<void>) | null = null
  /**
   * Runs once right after the next session retrieve has answered (e.g. the
   * shopper paying between our read and our next step).
   */
  afterNextRetrieve: ((id: string) => void) | null = null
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
    this.refunds.clear()
    this.refundIdempotent.clear()
    this.refundMode = { kind: "ok" }
    this.calls.length = 0
    this.idempotent.clear()
    this.failCreates = 0
    this.beforeNextCreate = null
    this.beforeNextRetrieve = null
    this.afterNextRetrieve = null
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
      amount: s.amount_total,
      currency: s.currency,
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
      amount: s.amount_total,
      currency: s.currency,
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

      if (url.pathname === "/v1/refunds") {
        if (req.method === "POST") {
          return this.createRefund(req, res, parseForm(body), idempotencyKey)
        }
        if (req.method === "GET") {
          return this.listRefunds(res, parseForm(url.search.replace(/^\?/, "")))
        }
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
          if (this.beforeNextRetrieve) {
            const hook = this.beforeNextRetrieve
            this.beforeNextRetrieve = null
            const answer = () =>
              this.send(res, 200, this.expand(session, expand))
            hook().then(answer, answer)
            return
          }
          this.send(res, 200, this.expand(session, expand))
          if (this.afterNextRetrieve) {
            const hook = this.afterNextRetrieve
            this.afterNextRetrieve = null
            hook(session.id)
          }
          return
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

  /**
   * The bank or card issuer returned a refund (B167-02): Stripe moves it to
   * `failed` (also from `succeeded`) and the amount counts as refundable
   * again. Returns a copy of the Refund object for a signed event.
   */
  failRefund(id: string, failure_reason = "expired_or_canceled_card") {
    const r = this.refunds.get(id)
    if (!r) throw new Error(`fixture: no refund ${id}`)
    r.status = "failed"
    r.failure_reason = failure_reason
    return { ...r, metadata: { ...r.metadata } }
  }

  private refunded(pi: string) {
    let sum = 0
    for (const r of this.refunds.values()) {
      if (
        r.payment_intent === pi &&
        r.status !== "failed" &&
        r.status !== "canceled"
      )
        sum += r.amount
    }
    return sum
  }

  private createRefund(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    p: Record<string, any>,
    idempotencyKey: string | undefined
  ) {
    const mode = this.refundMode
    const answer = (status: number, body: unknown) =>
      mode.kind === "drop_after_create"
        ? req.socket.destroy()
        : this.send(res, status, body)
    if (idempotencyKey && this.refundIdempotent.has(idempotencyKey)) {
      return answer(
        200,
        this.refunds.get(this.refundIdempotent.get(idempotencyKey)!)
      )
    }
    if (mode.kind === "refuse") {
      return this.send(res, 400, {
        error: {
          type: "invalid_request_error",
          code: mode.code,
          message: "fixture: refund refused",
        },
      })
    }
    const pi = this.paymentIntents.get(String(p.payment_intent ?? ""))
    if (!pi || pi.status !== "succeeded") {
      return this.send(res, 400, {
        error: {
          type: "invalid_request_error",
          code: "resource_missing",
          message: "No such payment_intent",
        },
      })
    }
    const amount =
      p.amount === undefined
        ? pi.amount - this.refunded(pi.id)
        : Number(p.amount)
    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      amount > pi.amount - this.refunded(pi.id)
    ) {
      return this.send(res, 400, {
        error: {
          type: "invalid_request_error",
          code: "amount_too_large",
          message: "fixture: refund exceeds the charge",
        },
      })
    }
    const refund: FixtureRefund = {
      id: `re_test_${randomBytes(12).toString("hex")}`,
      object: "refund",
      amount,
      currency: pi.currency,
      status: mode.kind === "pending" ? "pending" : "succeeded",
      payment_intent: pi.id,
      metadata: p.metadata ?? {},
      created: Math.floor(Date.now() / 1000),
    }
    this.refunds.set(refund.id, refund)
    if (idempotencyKey) this.refundIdempotent.set(idempotencyKey, refund.id)
    return answer(200, refund)
  }

  /** Newest first, Stripe's cursor pagination (limit, starting_after). */
  private listRefunds(res: http.ServerResponse, q: Record<string, any>) {
    const all = [...this.refunds.values()]
      .filter((r) => !q.payment_intent || r.payment_intent === q.payment_intent)
      .reverse()
    let from = 0
    if (q.starting_after) {
      from = all.findIndex((r) => r.id === q.starting_after) + 1
    }
    const limit = Math.min(Math.max(Number(q.limit ?? 10), 1), 100)
    const data = all.slice(from, from + limit)
    return this.send(res, 200, {
      object: "list",
      url: "/v1/refunds",
      has_more: from + limit < all.length,
      data,
    })
  }
}
