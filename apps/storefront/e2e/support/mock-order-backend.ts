// A tiny stand-in for the Medusa store routes the order page uses (AG-016-05),
// so the link, status, shipments and request journeys can run without a paid
// order (the real paid path needs Stripe). Used only by order-status.spec.ts
// when E2E_MOCK_ORDER_BACKEND_PORT is set; the storefront under test must be
// started with its backend URL pointing here. Never started in the real-stack run.
import { createServer, type Server } from "node:http"

export const MOCK_REF = "MockOrderRef0123456789"
export const MOCK_TOKEN = `l1.1900000000.${"B".repeat(43)}`
export const MOCK_EMAIL = "ada@example.com"

export type MockState = {
  shipped: boolean
  delivered: boolean
  cancelRequested: boolean
  requests: { path: string; body: unknown }[]
  statusTokens: (string | undefined)[]
}

export function freshState(): MockState {
  return {
    shipped: false,
    delivered: false,
    cancelRequested: false,
    requests: [],
    statusTokens: [],
  }
}

function statusBody(s: MockState) {
  return {
    state: "paid",
    order: {
      display_id: 1042,
      created_at: "2026-12-10T10:00:00.000Z",
      currency_code: "eur",
      items: [
        {
          title: "Mok",
          variant_title: "Wit",
          quantity: 2,
          unit_price: 12.95,
          total: 25.9,
        },
      ],
      subtotal: 25.9,
      shipping_total: 4.95,
      tax_total: 5.37,
      total: 30.85,
      shipping_address: {
        name: "Ada Lovelace",
        city: "Utrecht",
        country_code: "nl",
      },
      email: "a***@example.com",
    },
    shipments: s.shipped
      ? [
          {
            carrier: "postnl",
            tracking_number: "3SMOCK123",
            tracking_url: "https://tracking.example.test/3SMOCK123",
            status: s.delivered ? "delivered" : "in_transit",
            estimated_delivery: "2026-12-20T00:00:00.000Z",
            delivered_at: s.delivered ? "2026-12-19T12:00:00.000Z" : null,
          },
        ]
      : [],
    actions: {
      can_cancel: !s.shipped && !s.cancelRequested,
      can_return: s.delivered,
      cancellation_requested: s.cancelRequested,
    },
  }
}

export function startMockOrderBackend(
  port: number,
  state: MockState
): Promise<Server> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://mock")
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(body))
    }
    const chunks: Buffer[] = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", () => {
      const m = /^\/store\/ac\/orders\/([^/]+)\/status$/.exec(url.pathname)
      if (req.method === "GET" && m) {
        const token = req.headers["x-ac-order-token"] as string | undefined
        state.statusTokens.push(token)
        if (m[1] === MOCK_REF && token === MOCK_TOKEN)
          return send(200, statusBody(state))
        return send(404, { code: "not_found", message: "Order not found" })
      }
      const r = /^\/store\/ac\/self-service\/(cancel|return)-request$/.exec(
        url.pathname
      )
      if (req.method === "POST" && r) {
        const body = JSON.parse(Buffer.concat(chunks).toString() || "{}")
        state.requests.push({ path: url.pathname, body })
        const o = body.order ?? {}
        if (
          o.email !== MOCK_EMAIL ||
          o.token !== MOCK_TOKEN ||
          o.display_id !== 1042
        )
          return send(404, { code: "not_found", message: "Order not found" })
        if (r[1] === "cancel") {
          state.cancelRequested = true
          return send(202, { status: "cancellation_requested" })
        }
        return send(202, {
          status: "under_review",
          return_request_id: "ret_mock",
        })
      }
      send(404, { code: "not_found", message: "mock" })
    })
  })
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve(server))
  )
}
