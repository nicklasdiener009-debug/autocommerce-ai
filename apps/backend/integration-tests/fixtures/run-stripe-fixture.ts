/**
 * FIXTURE, not Stripe (B122-07). Runs the Stripe stand-in used by the backend
 * integration tests as a standalone process for the CI E2E job "e2e-stripe-mock",
 * plus a small control API so Playwright can play the customer's payment:
 *
 *   GET  /sessions                latest sessions (id, status, urls), newest last
 *   POST /pay      {session_id?}  mark the session paid and deliver the signed webhook
 *   POST /expire   {session_id?}  mark it expired and deliver checkout.session.expired
 *   POST /fail-next-create {n}    the next n Checkout Session creates answer HTTP 400
 *   POST /reset                   forget all sessions
 *
 * Without session_id the newest open session is used. Local only: both servers
 * bind 127.0.0.1, and the backend accepts STRIPE_FIXTURE_API_URL only with
 * NODE_ENV=test. Never started outside CI. Config (env): STRIPE_FIXTURE_PORT
 * (12111), STRIPE_FIXTURE_CONTROL_PORT (12112), STRIPE_WEBHOOK_SECRET,
 * E2E_BACKEND_URL (http://localhost:9000).
 *
 *   node -r ts-node/register/transpile-only integration-tests/fixtures/run-stripe-fixture.ts
 */
import http from "node:http"
import { signedEvent, WEBHOOK_PATH } from "../helpers"
import { StripeFixtureServer } from "./stripe-fixture-server"

const port = Number(process.env.STRIPE_FIXTURE_PORT ?? 12111)
const controlPort = Number(process.env.STRIPE_FIXTURE_CONTROL_PORT ?? 12112)
const backend = process.env.E2E_BACKEND_URL ?? "http://localhost:9000"
const secret = process.env.STRIPE_WEBHOOK_SECRET
if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is required")

const stripe = new StripeFixtureServer()
// The storefront only follows https://checkout.stripe.com; Playwright answers it
// with a stub page, so nothing leaves the machine.
stripe.hostedHost = "checkout.stripe.com"

function newestOpen(id?: string) {
  if (id) return stripe.mustGet(id)
  const open = [...stripe.sessions.values()].filter((s) => s.status === "open")
  const s = open[open.length - 1]
  if (!s) throw new Error("no open session")
  return s
}

async function deliver(type: string, session: { id: string }) {
  const ev = signedEvent(type, session as any, { secret })
  const r = await fetch(`${backend}${WEBHOOK_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": ev.header,
    },
    body: ev.payload,
  })
  return r.status
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  let raw = ""
  for await (const c of req) raw += c
  return raw ? JSON.parse(raw) : {}
}

async function main() {
  await stripe.start(port)
  http
    .createServer(async (req, res) => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(JSON.stringify(body))
      }
      try {
        const path = (req.url ?? "").split("?")[0]
        if (req.method === "GET" && path === "/sessions")
          return send(
            200,
            [...stripe.sessions.values()].map((s) => ({
              id: s.id,
              status: s.status,
              payment_status: s.payment_status,
              amount_total: s.amount_total,
              currency: s.currency,
              success_url: s.success_url,
              cancel_url: s.cancel_url,
              url: s.url,
            }))
          )
        if (req.method !== "POST") return send(404, { error: "not_found" })
        const body = await readJson(req)
        if (path === "/pay") {
          const s = newestOpen(body.session_id)
          const paid = stripe.markPaid(s.id)
          return send(200, {
            session_id: s.id,
            webhook_status: await deliver("checkout.session.completed", paid),
          })
        }
        if (path === "/expire") {
          const s = newestOpen(body.session_id)
          stripe.markExpired(s.id)
          return send(200, {
            session_id: s.id,
            webhook_status: await deliver(
              "checkout.session.expired",
              stripe.mustGet(s.id)
            ),
          })
        }
        if (path === "/fail-next-create") {
          stripe.failCreates = Number(body.n ?? 1)
          return send(200, { fail_creates: stripe.failCreates })
        }
        if (path === "/reset") {
          stripe.reset()
          return send(200, { ok: true })
        }
        return send(404, { error: "not_found" })
      } catch (e) {
        return send(400, { error: (e as Error).message })
      }
    })
    .listen(controlPort, "127.0.0.1")
  console.log(`stripe fixture on ${port}, control on ${controlPort}`)
}

void main()
