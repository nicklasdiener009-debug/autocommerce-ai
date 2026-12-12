import http from "node:http"
import net from "node:net"
import type { AddressInfo } from "node:net"

/**
 * Scripted fault servers for the fault-injection suite (AG-015-18). They run
 * on 127.0.0.1 only; real client libraries (Stripe SDK, nodemailer, ioredis)
 * talk to them, so the failure modes are real socket behaviour, not mocks.
 */

export type HttpStep =
  | { kind: "json"; status?: number; body: unknown }
  | { kind: "raw"; status?: number; body: string; type?: string }
  | { kind: "reset" } // destroy the socket without an answer
  | { kind: "truncate"; status?: number; body: string } // promise more than sent, then drop
  | { kind: "hang" } // never answer (client must time out)
  | { kind: "delay"; ms: number; then: HttpStep }

export type Seen = {
  method: string
  url: string
  headers: http.IncomingHttpHeaders
  body: string
}

export class FaultHttpServer {
  readonly seen: Seen[] = []
  private steps: HttpStep[] = []
  private fallback: HttpStep = { kind: "json", status: 500, body: {} }
  private server = http.createServer((req, res) => this.handle(req, res))
  private sockets = new Set<net.Socket>()
  port = 0

  constructor() {
    this.server.on("connection", (s) => {
      this.sockets.add(s)
      s.on("close", () => this.sockets.delete(s))
    })
  }

  /** Steps are consumed in order; `fallback` answers once they run out. */
  script(steps: HttpStep[], fallback?: HttpStep) {
    this.steps = [...steps]
    if (fallback) this.fallback = fallback
    this.seen.length = 0
  }

  async start() {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r))
    this.port = (this.server.address() as AddressInfo).port
    return this
  }

  get url() {
    return `http://127.0.0.1:${this.port}`
  }

  async stop() {
    for (const s of this.sockets) s.destroy()
    await new Promise<void>((r) => this.server.close(() => r()))
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", () => {
      this.seen.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      })
      this.run(this.steps.shift() ?? this.fallback, req, res)
    })
  }

  private run(
    step: HttpStep,
    req: http.IncomingMessage,
    res: http.ServerResponse
  ) {
    switch (step.kind) {
      case "json":
        res.writeHead(step.status ?? 200, {
          "content-type": "application/json",
        })
        res.end(JSON.stringify(step.body))
        return
      case "raw":
        res.writeHead(step.status ?? 200, {
          "content-type": step.type ?? "application/json",
        })
        res.end(step.body)
        return
      case "reset":
        req.socket.destroy()
        return
      case "truncate":
        res.writeHead(step.status ?? 200, {
          "content-type": "application/json",
          "content-length": String(step.body.length + 500),
        })
        res.write(step.body)
        setTimeout(() => req.socket.destroy(), 10)
        return
      case "hang":
        return
      case "delay":
        setTimeout(() => this.run(step.then, req, res), step.ms)
        return
    }
  }
}

/** A TCP server that accepts and says nothing (a hung Redis or SMTP relay). */
export async function startSilentTcp() {
  const sockets = new Set<net.Socket>()
  const server = net.createServer((s) => {
    sockets.add(s)
    s.on("close", () => sockets.delete(s))
    s.on("error", () => undefined)
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  return {
    port: (server.address() as AddressInfo).port,
    stop: async () => {
      for (const s of sockets) s.destroy()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

/** A port with nothing listening (connection refused). */
export async function closedPort(): Promise<number> {
  const s = net.createServer()
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r))
  const port = (s.address() as AddressInfo).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

export type SmtpBehaviour =
  | "ok"
  | "greeting_421" // 421 service not available
  | "rcpt_550" // permanent recipient refusal
  | "rcpt_451" // temporary refusal
  | "drop_after_data" // close the socket after DATA (outcome unknown)

/** Minimal SMTP server with scripted faults; counts accepted messages. */
export async function startFakeSmtp(
  behaviour: () => SmtpBehaviour = () => "ok"
) {
  const sockets = new Set<net.Socket>()
  const state = { accepted: 0, connections: 0 }
  const server = net.createServer((s) => {
    state.connections += 1
    sockets.add(s)
    s.on("close", () => sockets.delete(s))
    s.on("error", () => undefined)
    const b = behaviour()
    if (b === "greeting_421") {
      s.write("421 4.3.2 service not available\r\n")
      s.end()
      return
    }
    s.write("220 fake ESMTP\r\n")
    let inData = false
    let buf = ""
    s.on("data", (d) => {
      buf += d.toString("utf8")
      let i: number
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 2)
        if (inData) {
          if (line === ".") {
            inData = false
            if (b === "drop_after_data") {
              s.destroy()
              return
            }
            state.accepted += 1
            s.write("250 2.0.0 queued as FAKE1\r\n")
          }
          continue
        }
        const cmd = line.slice(0, 4).toUpperCase()
        if (cmd === "EHLO" || cmd === "HELO") s.write("250 fake\r\n")
        else if (cmd === "MAIL") s.write("250 ok\r\n")
        else if (cmd === "RCPT") {
          if (b === "rcpt_550") s.write("550 5.1.1 no such user\r\n")
          else if (b === "rcpt_451") s.write("451 4.7.1 try again later\r\n")
          else s.write("250 ok\r\n")
        } else if (cmd === "DATA") {
          inData = true
          s.write("354 go ahead\r\n")
        } else if (cmd === "QUIT") {
          s.write("221 bye\r\n")
          s.end()
        } else s.write("250 ok\r\n")
      }
    })
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  return {
    port: (server.address() as AddressInfo).port,
    state,
    stop: async () => {
      for (const s of sockets) s.destroy()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}
