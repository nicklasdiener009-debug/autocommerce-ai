import http from "node:http"
import type { AddressInfo } from "node:net"
import fc from "fast-check"
import { SupplierRateLimiter } from "../../../supplier/http"
import { checkImages, createImageChecker, readImageHeader } from ".."

// Real loopback connections; only a broken test should reach this limit.
jest.setTimeout(60_000)

const be32 = (n: number) =>
  Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
const be16 = (n: number) => Buffer.from([(n >> 8) & 255, n & 255])
const le16 = (n: number) => Buffer.from([n & 255, (n >> 8) & 255])
const le24 = (n: number) =>
  Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255])

function png(w: number, h: number) {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    be32(13),
    Buffer.from("IHDR"),
    be32(w),
    be32(h),
    Buffer.from([8, 2, 0, 0, 0]),
    be32(0),
  ])
}
function jpeg(w: number, h: number) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1]),
    be16(8),
    Buffer.from("Exif00"), // EXIF segment is skipped
    Buffer.from([0xff, 0xc4]),
    be16(4),
    Buffer.from([0, 0]),
    Buffer.from([0xff, 0xc2]), // progressive SOF2
    be16(11),
    Buffer.from([8]),
    be16(h),
    be16(w),
    Buffer.from([1, 1, 0x11, 0]),
    Buffer.from([0xff, 0xd9]),
  ])
}
const riff = (chunk: Buffer) =>
  Buffer.concat([
    Buffer.from("RIFF"),
    Buffer.alloc(4),
    Buffer.from("WEBP"),
    chunk,
  ])
function webpLossy(w: number, h: number) {
  return riff(
    Buffer.concat([
      Buffer.from("VP8 "),
      Buffer.alloc(4),
      Buffer.from([0, 0, 0, 0x9d, 0x01, 0x2a]),
      le16(w),
      le16(h),
    ])
  )
}
function webpLossless(w: number, h: number) {
  const bits = ((w - 1) | ((h - 1) << 14)) >>> 0
  return riff(
    Buffer.concat([
      Buffer.from("VP8L"),
      Buffer.alloc(4),
      Buffer.from([0x2f]),
      Buffer.from([
        bits & 255,
        (bits >> 8) & 255,
        (bits >> 16) & 255,
        (bits >>> 24) & 255,
      ]),
    ])
  )
}
function webpExtended(w: number, h: number) {
  return riff(
    Buffer.concat([
      Buffer.from("VP8X"),
      Buffer.alloc(4),
      Buffer.alloc(4),
      le24(w - 1),
      le24(h - 1),
    ])
  )
}
const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts)
  return Buffer.concat([be32(body.length + 8), Buffer.from(type), body])
}
function avif(w: number, h: number) {
  return Buffer.concat([
    box("ftyp", Buffer.from("avif"), be32(0), Buffer.from("mif1avif")),
    box(
      "meta",
      Buffer.alloc(4),
      box("iprp", box("ipco", box("ispe", Buffer.alloc(4), be32(w), be32(h))))
    ),
  ])
}

const FORMATS: [string, Buffer, string][] = [
  ["png", png(1200, 900), "image/png"],
  ["jpeg", jpeg(1600, 1000), "image/jpeg"],
  ["webp", webpLossy(1000, 800), "image/webp"],
  ["webp", webpLossless(640, 480), "image/webp"],
  ["webp", webpExtended(2000, 1500), "image/webp"],
  ["avif", avif(1024, 768), "image/avif"],
]

describe("readImageHeader", () => {
  it.each([
    ["png", png(1200, 900), 1200, 900],
    ["jpeg", jpeg(1600, 1000), 1600, 1000],
    ["webp", webpLossy(1000, 800), 1000, 800],
    ["webp", webpLossless(640, 480), 640, 480],
    ["webp", webpExtended(2000, 1500), 2000, 1500],
    ["avif", avif(1024, 768), 1024, 768],
  ])("reads %s", (format, buf, width, height) => {
    expect(readImageHeader(buf)).toEqual({ format, width, height })
  })

  it("avif: only the major brand avif, and no guess between several sizes", () => {
    const ispe = (w: number, h: number) =>
      box("ispe", Buffer.alloc(4), be32(w), be32(h))
    const file = (brand: string, ...sizes: Buffer[]) =>
      Buffer.concat([
        box("ftyp", Buffer.from(brand), be32(0), Buffer.from("mif1avif")),
        box("meta", Buffer.alloc(4), box("iprp", box("ipco", ...sizes))),
      ])
    expect(readImageHeader(file("mif1", ispe(900, 900)))).toBeNull()
    expect(readImageHeader(file("avis", ispe(900, 900)))).toBeNull()
    expect(
      readImageHeader(file("avif", ispe(900, 900), ispe(900, 900)))
    ).toEqual({ format: "avif", width: 900, height: 900 })
    for (const other of [ispe(8192, 8192), ispe(160, 120)])
      expect(readImageHeader(file("avif", ispe(1024, 1024), other))).toEqual({
        format: "avif",
        width: null,
        height: null,
      })
  })

  it("never throws on any prefix of a valid file", () => {
    for (const [, buf] of FORMATS) {
      for (let n = 0; n <= buf.length; n++) {
        const r = readImageHeader(buf.subarray(0, n))
        if (r) {
          if (r.width !== null) expect(r.width).toBeGreaterThan(0)
        }
      }
    }
  })

  it("gives null for other content", () => {
    expect(readImageHeader(Buffer.from("<svg></svg>"))).toBeNull()
    expect(readImageHeader(Buffer.from("GIF89a......"))).toBeNull()
    expect(readImageHeader(Buffer.alloc(0))).toBeNull()
  })

  it("rejects an HEIC brand and a zero-sized box loop", () => {
    expect(
      readImageHeader(
        box("ftyp", Buffer.from("heic"), be32(0), Buffer.from("mif1"))
      )
    ).toBeNull()
    const hostile = Buffer.concat([
      box("ftyp", Buffer.from("avif"), be32(0), Buffer.from("avif")),
      Buffer.from([0, 0, 0, 8, ...Buffer.from("meta")]),
      Buffer.alloc(64),
    ])
    expect(readImageHeader(hostile)?.format).toBe("avif")
  })

  it("a SOF-less JPEG is a JPEG of unknown size", () => {
    const b = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 2])
    expect(readImageHeader(b)).toEqual({
      format: "jpeg",
      width: null,
      height: null,
    })
  })

  it("random bytes never throw (property)", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 300 }), (a) => {
        readImageHeader(a)
      }),
      { numRuns: 500 }
    )
    // Random bytes behind each valid magic number, too.
    for (const [, buf] of FORMATS) {
      fc.assert(
        fc.property(fc.uint8Array({ maxLength: 120 }), fc.nat(40), (a, cut) => {
          readImageHeader(Buffer.concat([buf.subarray(0, cut), a]))
        }),
        { numRuns: 300 }
      )
    }
  })
})

describe("checkImages", () => {
  let server: http.Server
  let base: string
  const hits: string[] = []
  let routes: Record<
    string,
    (req: http.IncomingMessage, res: http.ServerResponse) => void
  >

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hits.push(req.url ?? "")
      const path = (req.url ?? "").split("?")[0]
      const h = routes[path]
      if (h) return h(req, res)
      res.statusCode = 404
      res.end()
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise((r) => server.close(() => r(null))))
  beforeEach(() => {
    hits.length = 0
    routes = {}
  })

  const NOW = new Date("2026-12-11T10:00:00.000Z")
  const testEnv = { NODE_ENV: "test", SUPPLIER_TEST_ALLOW_LOCALHOST: "1" }
  let clock = 0
  const run = (
    urls: string[],
    env: Record<string, string | undefined> = testEnv,
    opts: Record<string, unknown> = {}
  ) =>
    createImageChecker(
      env,
      {
        sleep: async () => {},
        // The shared limiter would make requests wait in real time and carry
        // its state from test to test. Wider than the checker's own limit of 3.
        limiter: new SupplierRateLimiter(
          { requests_per_minute: 600, max_concurrent: 10 },
          () => (clock += 1000),
          async () => {}
        ),
        ...opts,
      },
      () => NOW
    )(urls)
  const serve =
    (buf: Buffer, type?: string) => (_: unknown, res: http.ServerResponse) => {
      if (type) res.setHeader("content-type", type)
      res.end(buf)
    }

  it.each(FORMATS)("reads %s over the network", async (format, buf, type) => {
    routes["/a"] = serve(buf, type)
    const [f] = await run([`${base}/a`])
    const h = readImageHeader(buf)!
    expect(f).toMatchObject({
      kind: "remote",
      outcome: "ok",
      format,
      width: h.width,
      height: h.height,
      bytes: buf.length,
      checked_at: NOW.toISOString(),
    })
  })

  it("does not wait for a long Retry-After", async () => {
    let n = 0
    routes["/busy"] = (_, res) => {
      n++
      res.statusCode = 429
      res.setHeader("retry-after", "300")
      res.end()
    }
    const sleeps: number[] = []
    const out = await run([`${base}/busy`], testEnv, {
      sleep: async (ms: number) => void sleeps.push(ms),
    })
    expect(out[0].outcome).toBe("unreachable")
    expect(n).toBe(1)
    expect(sleeps).toEqual([])
  })

  it("a redirect to a listed private address is unsafe", async () => {
    routes["/meta"] = (_, res) => {
      res.statusCode = 302
      res.setHeader("location", "https://169.254.169.254/latest.png")
      res.end()
    }
    const out = await run([`${base}/meta`], {
      ...testEnv,
      CATALOGUE_IMAGE_HOSTS: "169.254.169.254",
    })
    expect(out[0].outcome).toBe("unsafe")
  })

  it("keeps only the host of images after the tenth and refuses long URLs", async () => {
    const env = { CATALOGUE_IMAGE_HOSTS: "img.example.test" }
    const demo = Array.from({ length: 10 }, (_, i) => `/demo/${i}.svg`)
    const out = await run([...demo, "https://evil.test/secret/x.png?k=v"], env)
    expect(out[10]).toMatchObject({
      url: "https://evil.test/",
      outcome: "not_checked",
    })
    const long = `https://img.example.test/${"a".repeat(600)}.jpg`
    expect((await run([long], env))[0].outcome).toBe("unsafe")
  })

  it("never fetches a URL form the storefront would drop", async () => {
    routes["/a"] = serve(png(800, 800), "image/png")
    const out = await run([
      `${base}/a?token=secret`,
      `${base}/a#x`,
      `${base}/a b`,
      `${base}\\a`,
    ])
    expect(out.map((o) => o.outcome)).toEqual(Array(4).fill("unsafe"))
    expect(JSON.stringify(out)).not.toContain("secret")
    const port = await run(["https://img.example.test:443/a.png"], {
      CATALOGUE_IMAGE_HOSTS: "img.example.test",
    })
    expect(port[0].outcome).toBe("unsafe")
    expect(hits).toEqual([])
  })

  it("keeps input order, treats /demo/*.svg as local and never fetches it", async () => {
    routes["/a"] = serve(png(800, 800), "image/png")
    const out = await run([
      "/demo/x-1.svg",
      `${base}/a`,
      "/demo/../x.svg",
      "relative.png",
      "http://[bad",
    ])
    expect(out.map((o) => o.outcome)).toEqual([
      "ok",
      "ok",
      "unsafe",
      "unsafe",
      "unsafe",
    ])
    expect(out[0]).toMatchObject({
      kind: "local_demo",
      format: "svg",
      checked_at: null,
      bytes: null,
    })
    expect(out[2].kind).toBe("remote")
    expect(hits).toEqual(["/a"])
  })

  it("host_not_allowed: not listed, http, other port; stores no path or query", async () => {
    const env = { CATALOGUE_IMAGE_HOSTS: "img.example.test" }
    const out = await run(
      [
        "https://evil.example.test/p/secret.png?k=v",
        "http://img.example.test/a.png",
        "https://img.example.test:8443/a.png",
      ],
      env
    )
    expect(out.map((o) => o.outcome)).toEqual(Array(3).fill("host_not_allowed"))
    expect(out[0].url).toBe("https://evil.example.test/")
    expect(out.every((o) => o.checked_at === null)).toBe(true)
    const empty = await run(["https://img.example.test/a.png"], {})
    expect(empty[0].outcome).toBe("host_not_allowed")
  })

  it("unsafe: credentials, private address, redirect to a private or unlisted target", async () => {
    const env = { CATALOGUE_IMAGE_HOSTS: "img.example.test" }
    const cred = await run(["https://user:pw@img.example.test/a.png"], env)
    expect(cred[0].outcome).toBe("unsafe")
    expect(JSON.stringify(cred)).not.toContain("pw")
    const resolved: string[] = []
    const priv = await run(["https://img.example.test/a.png"], env, {
      resolve: async (h: string) => {
        resolved.push(h)
        return [{ address: "10.0.0.5", family: 4 }]
      },
    })
    expect(priv[0].outcome).toBe("unsafe")
    expect(resolved).toEqual(["img.example.test"])
    const redirectTo =
      (loc: string) => (_: unknown, res: http.ServerResponse) => {
        res.statusCode = 302
        res.setHeader("location", loc)
        res.end()
      }
    routes["/off"] = redirectTo("http://img.example.test/x.png")
    routes["/meta"] = redirectTo("https://169.254.169.254/latest")
    routes["/other"] = redirectTo("https://evil.example.test/x.png")
    routes["/cred"] = redirectTo("https://u:p@img.example.test/x.png")
    routes["/bad"] = redirectTo("http://[bad")
    const out = await run(
      ["off", "meta", "other", "cred", "bad"].map((p) => `${base}/${p}`)
    )
    expect(out.map((o) => o.outcome)).toEqual(Array(5).fill("unsafe"))
  })

  it("never follows a redirect: same host or listed host is unreachable", async () => {
    let followed = 0
    routes["/r"] = (_, res) => {
      res.statusCode = 302
      res.setHeader("location", "/real")
      res.end()
    }
    routes["/real"] = (_, res) => {
      followed++
      res.end(png(900, 900))
    }
    routes["/loop"] = (_, res) => {
      res.statusCode = 301
      res.setHeader("location", "/loop")
      res.end()
    }
    const out = await run([`${base}/r`, `${base}/loop`])
    expect(out.map((o) => o.outcome)).toEqual(["unreachable", "unreachable"])
    expect(followed).toBe(0)
    // A redirect to a target on the same (allowed) host is not followed either.
    routes["/listed"] = (_, res) => {
      res.statusCode = 307
      res.setHeader("location", `${base}/real`)
      res.end()
    }
    expect((await run([`${base}/listed`], testEnv))[0].outcome).toBe(
      "unreachable"
    )
    expect(followed).toBe(0)
  })

  it("unreachable: 404, 500 (one retry only), 403, closed connection, DNS failure", async () => {
    let n = 0
    routes["/five"] = (_, res) => {
      n++
      res.statusCode = 500
      res.end()
    }
    routes["/forbidden"] = (_, res) => {
      res.statusCode = 403
      res.end()
    }
    routes["/drop"] = (req) => req.socket.destroy()
    const out = await run([
      `${base}/missing`,
      `${base}/five`,
      `${base}/forbidden`,
      `${base}/drop`,
    ])
    expect(out.map((o) => o.outcome)).toEqual(Array(4).fill("unreachable"))
    expect(n).toBe(2)
    const dns = await run(
      ["https://img.example.test/a.png"],
      { CATALOGUE_IMAGE_HOSTS: "img.example.test" },
      {
        resolve: async () => {
          throw new Error("ENOTFOUND")
        },
      }
    )
    expect(dns[0]).toMatchObject({
      outcome: "unreachable",
      bytes: null,
      checked_at: null,
    })
  })

  it("too_large: declared and streamed", async () => {
    routes["/declared"] = (_, res) => {
      res.setHeader("content-length", String(6 * 1024 * 1024))
      res.write(png(10, 10))
      setTimeout(() => res.destroy(), 50)
    }
    routes["/streamed"] = (_, res) => {
      const chunk = Buffer.alloc(1024 * 1024, 1)
      for (let i = 0; i < 7; i++) res.write(chunk)
      res.end()
    }
    const out = await run([`${base}/declared`, `${base}/streamed`])
    expect(out.map((o) => o.outcome)).toEqual(["too_large", "too_large"])
  })

  it("bad_format: html, svg, truncated magic, content-type contradiction", async () => {
    routes["/html"] = serve(Buffer.from("<html>nope</html>"), "image/png")
    routes["/svg"] = serve(Buffer.from("<svg xmlns='x'/>"), "image/svg+xml")
    routes["/empty"] = serve(Buffer.alloc(0))
    routes["/lie"] = serve(png(900, 900), "image/jpeg")
    routes["/text"] = serve(png(900, 900), "text/html")
    routes["/neutral"] = serve(png(900, 900), "application/octet-stream")
    const out = await run(
      ["html", "svg", "empty", "lie", "text", "neutral"].map(
        (p) => `${base}/${p}`
      )
    )
    expect(out.map((o) => o.outcome)).toEqual([
      "bad_format",
      "bad_format",
      "bad_format",
      "bad_format",
      "bad_format",
      "ok",
    ])
    expect(out[0]).toMatchObject({
      bytes: 17,
      checked_at: NOW.toISOString(),
      format: null,
    })
  })

  it("a truncated image of known format is ok with null dimensions", async () => {
    routes["/t"] = serve(png(900, 900).subarray(0, 12), "image/png")
    expect((await run([`${base}/t`]))[0]).toMatchObject({
      outcome: "ok",
      format: "png",
      width: null,
      height: null,
    })
  })

  it("checks at most 10 images and 3 at a time", async () => {
    let active = 0
    let peak = 0
    const slow = (_: unknown, res: http.ServerResponse) => {
      active++
      peak = Math.max(peak, active)
      setTimeout(() => {
        active--
        res.setHeader("content-type", "image/png")
        res.end(png(900, 900))
      }, 30)
    }
    const urls = Array.from({ length: 13 }, (_, i) => {
      routes[`/s${i}`] = slow
      return `${base}/s${i}`
    })
    const out = await run(urls)
    expect(out.slice(0, 10).every((o) => o.outcome === "ok")).toBe(true)
    expect(out.slice(10).map((o) => o.outcome)).toEqual(
      Array(3).fill("not_checked")
    )
    expect(hits).toHaveLength(10)
    expect(peak).toBeLessThanOrEqual(3)
  })

  it("checkImages works with a fake client and no network", async () => {
    const calls: string[] = []
    const client = {
      get: async (req: { url: string }, list: string) => {
        calls.push(`${list} ${req.url}`)
        return {
          status: 200,
          headers: { "content-type": "image/png" },
          body: png(500, 400).toString("latin1"),
          url: req.url,
        }
      },
    }
    const out = await checkImages(["https://img.example.test/a.png"], {
      client,
      now: () => NOW,
      env: { CATALOGUE_IMAGE_HOSTS: "img.example.test" },
    })
    expect(out[0]).toMatchObject({ outcome: "ok", width: 500, height: 400 })
    expect(calls).toEqual(["image https://img.example.test/a.png"])
  })
})
