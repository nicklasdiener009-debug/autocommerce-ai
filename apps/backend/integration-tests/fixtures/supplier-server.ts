import http from "node:http"
import type { AddressInfo } from "node:net"

/**
 * FIXTURE, not a real supplier. A controlled local supplier API for the
 * connector tests (supplier-pipeline.md section 5.2): synthetic "acme-test"
 * data only, bound to 127.0.0.1, with switchable failure modes. It records
 * paths, query strings and whether an auth header was present; it never
 * records header values.
 */

export type SupplierServerMode =
  | "ok"
  | "unauthorized"
  | "rate_limited"
  | "slow"
  | "server_error"
  | "malformed_json"
  | "wrong_shape"
  | "wrong_content_type"
  | "empty"
  | "partial"
  | "redirect_same_host"
  | "redirect_other_host"
  | "redirect_loop"
  | "oversized"
  | "deep_json"

export type RecordedRequest = {
  path: string
  query: Record<string, string>
  authPresent: boolean
}

export type AcmeVariant = {
  variant_id: string
  sku: string
  ean?: string
  size?: string
  net_price: string
  currency: string
  availability: string
  qty: number
}
export type AcmeProduct = {
  product_id: string
  updated_at: string
  seq: number
  brand: string
  name_de: string
  name_nl?: string
  description_de?: string
  category: string
  images: string[]
  specs: Record<string, string>
  variants: AcmeVariant[]
}

/** Deterministic synthetic catalogue: `count` products with 2 variants each. */
export function acmeCatalogue(count = 5): AcmeProduct[] {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1
    return {
      product_id: `ACME-P${n}`,
      updated_at: new Date(Date.UTC(2026, 10, 20, 8, n)).toISOString(),
      seq: 100 + n,
      brand: "Acme Test",
      name_de: `Testprodukt ${n}`,
      name_nl: `Testproduct ${n}`,
      description_de: `Synthetisches Testprodukt Nummer ${n}.`,
      category: "test-category",
      images: [`https://img.example.test/acme/p${n}.jpg`],
      specs: { Material: "Baumwolle", Gewicht: `${100 * n} g` },
      variants: ["S", "M"].map((size, j) => ({
        variant_id: `ACME-P${n}-${size}`,
        sku: `ACME-${n}-${size}`,
        size,
        net_price: `${10 + n},${j === 0 ? "50" : "90"}`,
        currency: "EUR",
        availability: n % 3 === 0 ? "nicht verfügbar" : "auf Lager",
        qty: n % 3 === 0 ? 0 : 10 * n + j,
      })),
    }
  })
}

export class SupplierTestServer {
  mode: SupplierServerMode = "ok"
  /** Requests answered with `mode` before the server behaves as `ok` again. */
  failTimes = Number.POSITIVE_INFINITY
  retryAfter = "1"
  slowMs = 1500
  /** Default page size for `limit`. */
  pageSize = 2
  /** When set, requests without this exact header value get 401. */
  requireHeader?: { name: string; value: string }
  products: AcmeProduct[] = acmeCatalogue()
  readonly requests: RecordedRequest[] = []
  private server?: http.Server
  private failures = 0
  port = 0

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`
  }

  reset(): void {
    this.mode = "ok"
    this.failTimes = Number.POSITIVE_INFINITY
    this.retryAfter = "1"
    this.slowMs = 1500
    this.pageSize = 2
    this.requireHeader = undefined
    this.products = acmeCatalogue()
    this.requests.length = 0
    this.failures = 0
  }

  async start(): Promise<string> {
    this.server = http.createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r))
    this.port = (this.server.address() as AddressInfo).port
    return this.baseUrl
  }

  async stop(): Promise<void> {
    if (!this.server) return
    this.server.closeAllConnections?.()
    await new Promise<void>((r) => this.server!.close(() => r()))
    this.server = undefined
  }

  private json(
    res: http.ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {}
  ) {
    const text = JSON.stringify(body)
    res.writeHead(status, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(text),
      ...headers,
    })
    res.end(text)
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", this.baseUrl)
    const query = Object.fromEntries(url.searchParams)
    const authPresent = !!(
      this.requireHeader && req.headers[this.requireHeader.name.toLowerCase()]
    )
    this.requests.push({
      path: url.pathname,
      query,
      authPresent: authPresent || !!req.headers.authorization,
    })

    if (
      this.requireHeader &&
      req.headers[this.requireHeader.name.toLowerCase()] !==
        this.requireHeader.value
    ) {
      return this.json(res, 401, { error: "unauthorized" })
    }

    const failing = this.mode !== "ok" && this.failures < this.failTimes
    const pageNo = this.pageNumber(query)
    if (failing && !(this.mode === "partial" && pageNo === 1)) {
      this.failures++
      switch (this.mode) {
        case "unauthorized":
          return this.json(res, 401, { error: "unauthorized" })
        case "rate_limited":
          return this.json(
            res,
            429,
            { error: "slow down" },
            { "retry-after": this.retryAfter }
          )
        case "server_error":
        case "partial":
          return this.json(res, 503, { error: "unavailable" })
        case "slow":
          await new Promise((r) => setTimeout(r, this.slowMs))
          break
        case "malformed_json":
          res.writeHead(200, { "content-type": "application/json" })
          return res.end('{"data": [ {"product_id": "ACME-P1", ')
        case "wrong_shape":
          return this.json(res, 200, { data: { not: "a list" } })
        case "wrong_content_type":
          res.writeHead(200, { "content-type": "text/html" })
          return res.end("<html>maintenance</html>")
        case "empty":
          return this.json(res, 200, { data: [], meta: {} })
        case "redirect_same_host":
          if (!query.redirected) {
            url.searchParams.set("redirected", "1")
            res.writeHead(302, { location: url.pathname + url.search })
            return res.end()
          }
          break
        case "redirect_other_host":
          res.writeHead(302, {
            location: `http://localhost:${this.port}${url.pathname}${url.search}`,
          })
          return res.end()
        case "redirect_loop":
          res.writeHead(302, {
            location: `${url.pathname}?loop=${Number(query.loop ?? 0) + 1}`,
          })
          return res.end()
        case "oversized": {
          res.writeHead(200, { "content-type": "application/json" })
          const chunk = Buffer.alloc(1024 * 1024, 0x20)
          for (let i = 0; i < 12 && !res.destroyed; i++) res.write(chunk)
          return res.end()
        }
        case "deep_json":
          res.writeHead(200, { "content-type": "application/json" })
          return res.end("[".repeat(40) + "]".repeat(40))
      }
    }

    switch (url.pathname) {
      case "/v1/products":
        return this.list(
          res,
          query,
          this.products.map((p) => ({ ...p }))
        )
      case "/v1/updates": {
        const since = Date.parse(query.changed_since ?? "")
        if (Number.isNaN(since))
          return this.json(res, 400, { error: "changed_since required" })
        return this.list(
          res,
          query,
          this.products.filter((p) => Date.parse(p.updated_at) >= since)
        )
      }
      case "/v1/stock":
        return this.list(
          res,
          query,
          this.products.flatMap((p) =>
            p.variants.map((v) => ({
              variant_id: v.variant_id,
              availability: v.availability,
              qty: v.qty,
              updated_at: p.updated_at,
              seq: p.seq,
            }))
          )
        )
      case "/v1/prices":
        return this.list(
          res,
          query,
          this.products.flatMap((p) =>
            p.variants.map((v) => ({
              variant_id: v.variant_id,
              net_price: v.net_price,
              currency: v.currency,
              updated_at: p.updated_at,
            }))
          )
        )
      default:
        return this.json(res, 404, { error: "not found" })
    }
  }

  private pageNumber(q: Record<string, string>): number {
    const limit = Number(q.limit ?? this.pageSize)
    if (q.page) return Number(q.page)
    if (q.offset) return Math.floor(Number(q.offset) / limit) + 1
    if (q.cursor)
      return (
        Math.floor(
          Number(Buffer.from(q.cursor, "base64url").toString()) / limit
        ) + 1
      )
    return 1
  }

  /** Serves every pagination style at once: page, offset, cursor and link. */
  private list(
    res: http.ServerResponse,
    q: Record<string, string>,
    all: unknown[]
  ) {
    const limit = Math.max(1, Math.min(100, Number(q.limit ?? this.pageSize)))
    let offset = 0
    if (q.offset) offset = Number(q.offset)
    else if (q.cursor)
      offset = Number(Buffer.from(q.cursor, "base64url").toString())
    else if (q.page) offset = (Number(q.page) - 1) * limit
    const data = all.slice(offset, offset + limit)
    const more = offset + limit < all.length
    const next = new URLSearchParams(q)
    next.delete("redirected")
    next.set("page", String(Math.floor(offset / limit) + 2))
    next.set("limit", String(limit))
    next.delete("offset")
    next.delete("cursor")
    return this.json(res, 200, {
      generated_at: "2026-11-27T12:00:00.000Z",
      data,
      meta: {
        total: all.length,
        next_cursor: more
          ? Buffer.from(String(offset + limit)).toString("base64url")
          : null,
        next: more
          ? `/v1/${res.req.url?.split("?")[0].split("/").pop()}?${next}`
          : null,
      },
    })
  }
}
