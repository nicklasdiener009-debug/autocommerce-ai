import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import Stripe from "stripe"
import { errorHandler } from "@medusajs/framework/http"
import middlewares from "../../middlewares"
import {
  STRIPE_WEBHOOK_BODY_LIMIT,
  STRIPE_WEBHOOK_PATH,
} from "../stripe-webhook"
import { verifyStripeEvent } from "../../../modules/stripe-checkout/signature"

/**
 * B115-05: the Stripe webhook route has an explicit raw-body limit. Runs
 * Medusa's own body-parser stack and error handler on a local Express app
 * (no database): oversized bodies get 413 before any handler, bodies under
 * the limit keep their raw bytes so the signature check still runs on them.
 */

// Medusa does not export the stack from its package entry, and express is
// Medusa's own dependency (not ours): load both from Medusa's install.
const medusaHttp = path.dirname(require.resolve("@medusajs/framework/http"))
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createBodyParserMiddlewaresStack } = require(
  path.join(medusaHttp, "middlewares", "bodyparser.js")
)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const express = require(require.resolve("express", { paths: [medusaHttp] }))

const SECRET = "whsec_" + "unit_body_limit"

const routeEntry = () =>
  (middlewares as any).routes.find(
    (r: any) => r.matcher === STRIPE_WEBHOOK_PATH
  )

/** A Stripe-shaped event padded to about `bytes` bytes. */
const eventOfSize = (bytes: number) => {
  const base = {
    id: "evt_body_limit",
    object: "event",
    type: "checkout.session.completed",
    data: { object: { id: "cs_test_x", object: "checkout.session" } },
    pad: "",
  }
  base.pad = "x".repeat(Math.max(0, bytes - JSON.stringify(base).length))
  return JSON.stringify(base)
}

const sign = (payload: string) =>
  Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET })

let server: http.Server
let url: string
const reached = jest.fn()

beforeAll(async () => {
  const config = routeEntry().bodyParser
  const finder = {
    find: (p: string) => (p === STRIPE_WEBHOOK_PATH ? { config } : undefined),
  }
  const app = express()
  app.use(...createBodyParserMiddlewaresStack(STRIPE_WEBHOOK_PATH, finder))
  app.post(STRIPE_WEBHOOK_PATH, (req: any, res: any) => {
    reached()
    try {
      const event = verifyStripeEvent(
        req.rawBody,
        req.headers["stripe-signature"],
        SECRET
      )
      res.status(200).json({ id: event.id })
    } catch {
      res.status(400).json({ message: "invalid signature" })
    }
  })
  app.use(errorHandler())
  server = app.listen(0, "127.0.0.1")
  await new Promise((r) => server.once("listening", r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${STRIPE_WEBHOOK_PATH}`
})

afterAll(async () => {
  await new Promise((r) => server.close(r))
})

beforeEach(() => reached.mockClear())

const post = (body: string, signature?: string) =>
  fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(signature ? { "stripe-signature": signature } : {}),
    },
    body,
  })

describe("Stripe webhook body limit (B115-05)", () => {
  it("the route sets an explicit limit and keeps the raw body", () => {
    expect(STRIPE_WEBHOOK_BODY_LIMIT).toBe("1mb")
    expect(routeEntry().bodyParser).toEqual({
      preserveRawBody: true,
      sizeLimit: STRIPE_WEBHOOK_BODY_LIMIT,
    })
  })

  it.each([2 * 1024, 150 * 1024, 900 * 1024])(
    "a signed %d-byte event (above the old 100 KB default) is verified on its raw bytes",
    async (size) => {
      const payload = eventOfSize(size)
      const res = await post(payload, sign(payload))
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ id: "evt_body_limit" })
    }
  )

  it("the signature check still runs: a tampered large body is refused", async () => {
    const payload = eventOfSize(300 * 1024)
    const header = sign(payload)
    const res = await post(payload.replace('"pad":"x', '"pad":"y'), header)
    expect(res.status).toBe(400)
    expect(reached).toHaveBeenCalledTimes(1)
  })

  it("an oversized body gets 413 and never reaches the handler", async () => {
    const payload = eventOfSize(1024 * 1024 + 1024)
    const res = await post(payload, sign(payload))
    expect(res.status).toBe(413)
    expect(reached).not.toHaveBeenCalled()
  })
})
