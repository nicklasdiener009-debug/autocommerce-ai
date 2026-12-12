import { createRequire } from "node:module"
import { join } from "node:path"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { installAccessLogPrivacy, refererOrigin } from "../install"

/**
 * Real express + morgan (the exact modules @medusajs/framework loads) with
 * the same JSON line shape as the framework's production access log
 * (express-loader.js jsonFormat). Paths covered: 200, a 401 from an auth
 * middleware, a 404 with no route, and a 500 from the error handler.
 */
const fw = createRequire(
  createRequire(join(process.cwd(), "noop.js")).resolve("@medusajs/framework")
)
const express = fw("express")
const morgan = fw("morgan")

function get(port: number, path: string, headers: Record<string, string>) {
  return new Promise<number>((resolve, reject) => {
    http
      .get({ port, path, headers }, (res) => {
        res.resume()
        res.on("end", () => resolve(res.statusCode ?? 0))
      })
      .on("error", reject)
  })
}

describe("access log privacy on every path", () => {
  const lines: Record<string, any>[] = []
  let server: http.Server
  let port: number

  beforeAll(async () => {
    installAccessLogPrivacy()
    expect(installAccessLogPrivacy()).toBe(false) // idempotent
    const app = express()
    app.set("trust proxy", 1)
    app.use(
      morgan(
        (t: any, req: any, res: any) =>
          JSON.stringify({
            client_ip: req.ip || "-",
            path: t.url(req, res),
            status: Number(t.status(req, res)),
            referrer: t.referrer(req, res) || "-",
            user_agent: t["user-agent"](req, res),
          }),
        { stream: { write: (m: string) => lines.push(JSON.parse(m)) } }
      )
    )
    app.get("/ok", (_req: any, res: any) => res.send("ok"))
    app.use("/admin", (_req: any, res: any) => res.status(401).send("no"))
    app.get("/boom", () => {
      throw new Error("boom")
    })
    app.use((err: any, _req: any, res: any, _next: any) =>
      res.status(500).send("err")
    )
    server = app.listen(0)
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => new Promise((r) => server.close(() => r(undefined))))

  it.each([
    ["/ok", 200],
    ["/admin/products", 401],
    ["/nothing-here", 404],
    ["/boom", 500],
  ])(
    "%s -> %i logs only a prefix, redacted UA and referrer origin",
    async (path, status) => {
      lines.length = 0
      const code = await get(port, path, {
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64) SecretBrowser/1.0",
        "x-forwarded-for": "203.0.113.77",
        referer: "https://shop.example/orders/ord_SECRET?email=a@b.nl",
      })
      expect(code).toBe(status)
      await new Promise((r) => setTimeout(r, 20))
      const line = lines[0]
      expect(line.status).toBe(status)
      expect(line.client_ip).toBe("203.0.113.0/24")
      expect(line.user_agent).toBe("redacted")
      expect(line.referrer).toBe("https://shop.example")
      expect(JSON.stringify(line)).not.toMatch(
        /203\.0\.113\.77|Mozilla|SECRET|a@b/
      )
    }
  )
})

describe("refererOrigin", () => {
  it.each([
    ["https://shop.example/a/b?c=d#e", "https://shop.example"],
    ["http://localhost:8000/x", "http://localhost:8000"],
    ["javascript:alert(1)", "-"],
    ["not a url", "-"],
    ["", "-"],
    [undefined, "-"],
  ])("%s -> %s", (input, out) => {
    expect(refererOrigin(input)).toBe(out)
  })
})
