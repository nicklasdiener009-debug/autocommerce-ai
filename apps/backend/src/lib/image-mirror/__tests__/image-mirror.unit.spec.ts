import { mkdtemp, readdir, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  foreignImageHosts,
  mirrorImage,
  mirrorImages,
  imageMirrorFor,
  isOwnImagePath,
  sharpEncoder,
  sniffType,
  type MirrorDeps,
} from "../index"

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(50, 1),
])
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(20, 2),
])
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'
)

const encode = async () => [
  { width: 480, data: Buffer.from("a") },
  { width: 1200, data: Buffer.from("b") },
]

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "mirror-"))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

function deps(res: any, extra: Partial<MirrorDeps> = {}): MirrorDeps {
  return {
    fetch: {
      get: async () => (typeof res === "function" ? res() : res),
    },
    encode,
    dir,
    baseUrl: "https://media.example/mirror",
    ...extra,
  }
}
const ok = (body: Buffer, type = "image/jpeg") => ({
  status: 200,
  headers: { "content-type": type },
  body: body.toString("latin1"),
})
const URL1 = "https://supplier.example/a.jpg"

describe("mirrorImage", () => {
  it("stores two sizes under our own names and audits hash + original URL", async () => {
    const audits: any[] = []
    const r = await mirrorImage(
      URL1,
      deps(ok(JPEG), { onAudit: (a) => audits.push(a) })
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.url).toMatch(
      /^https:\/\/media\.example\/mirror\/[0-9a-f]{64}-1200\.webp$/
    )
    expect(r.url).not.toContain("supplier.example")
    expect((await readdir(dir)).sort()).toHaveLength(2)
    expect(audits[0]).toMatchObject({ sha256: r.sha256, original_url: URL1 })
  })

  it("rejects svg, html and other types", async () => {
    for (const type of [
      "image/svg+xml",
      "text/html",
      "application/octet-stream",
    ]) {
      expect(await mirrorImage(URL1, deps(ok(SVG, type)))).toEqual({
        ok: false,
        reason: "type_not_allowed",
      })
    }
  })

  it("rejects bytes that are not what the header says (content sniffing)", async () => {
    expect(await mirrorImage(URL1, deps(ok(SVG, "image/jpeg")))).toEqual({
      ok: false,
      reason: "type_mismatch",
    })
    expect(await mirrorImage(URL1, deps(ok(PNG, "image/jpeg")))).toEqual({
      ok: false,
      reason: "type_mismatch",
    })
  })

  it("fetch errors (blocked host, redirect, timeout) and bad status give no image", async () => {
    expect(
      await mirrorImage(
        URL1,
        deps(() => Promise.reject(new Error("host_not_allowed")))
      )
    ).toEqual({ ok: false, reason: "fetch_failed" })
    expect(
      await mirrorImage(URL1, deps({ status: 302, headers: {}, body: "" }))
    ).toEqual({ ok: false, reason: "bad_status" })
  })

  it("a decoder failure (bomb, corrupt file) stores nothing", async () => {
    const r = await mirrorImage(
      URL1,
      deps(ok(JPEG), {
        encode: async () => Promise.reject(new Error("pixel limit")),
      })
    )
    expect(r).toEqual({ ok: false, reason: "decode_failed" })
    expect(await readdir(dir)).toHaveLength(0)
  })

  it("stored names never come from the URL (no path traversal)", async () => {
    const r = await mirrorImage(
      "https://supplier.example/../../etc/passwd.jpg",
      deps(ok(JPEG))
    )
    expect(r.ok).toBe(true)
    for (const f of await readdir(dir))
      expect(f).toMatch(/^[0-9a-f]{64}-\d+\.webp$/)
  })

  it("mirrorImages drops failures and never returns a supplier URL", async () => {
    let n = 0
    const out = await mirrorImages(
      [URL1, "https://supplier.example/b.jpg"],
      deps(() => (n++ === 0 ? ok(JPEG) : ok(SVG, "image/svg+xml")))
    )
    expect(out.urls).toHaveLength(1)
    expect(out.dropped).toEqual(["type_not_allowed"])
    expect(out.urls.join()).not.toContain("supplier.example")
  })
})

describe("sniffType", () => {
  it("knows jpeg, png, webp only", () => {
    expect(sniffType(JPEG)).toBe("image/jpeg")
    expect(sniffType(PNG)).toBe("image/png")
    expect(sniffType(Buffer.from("RIFF1234WEBPxxxx"))).toBe("image/webp")
    expect(sniffType(SVG)).toBeNull()
    expect(sniffType(Buffer.from("GIF89a"))).toBeNull()
  })
})

describe("foreignImageHosts (rendered HTML scan)", () => {
  const own = ["media.example", "shop.example"]
  it("finds supplier hosts in img, srcset, og:image and JSON-LD", () => {
    const html = `<img src="https://media.example/mirror/a.webp">
      <img srcset="https://cdn.supplier.example/x.jpg 1x, /local.webp 2x">
      <meta property="og:image" content="https://other.example/o.png">
      <script type="application/ld+json">{"image":"https://third.example/i.jpg"}</script>
      <a href="https://supplier.example/page">link</a>`
    expect(foreignImageHosts(html, own).sort()).toEqual([
      "cdn.supplier.example",
      "other.example",
      "third.example",
    ])
  })
  it("is empty for a page that uses only our own images", () => {
    expect(
      foreignImageHosts(
        `<img src="/_next/image?url=%2Fa"><img src="https://media.example/m/a.webp">`,
        own
      )
    ).toEqual([])
  })
})

describe("sharpEncoder (real decode)", () => {
  it("re-encodes a png to two webp sizes and refuses garbage", async () => {
    const sharp = (await import("sharp")).default
    const png = await sharp({
      create: { width: 2000, height: 1000, channels: 3, background: "#336699" },
    })
      .png()
      .toBuffer()
    const out = await sharpEncoder(png)
    expect(out.map((o: { width: number }) => o.width)).toEqual([480, 1200])
    expect((await sharp(out[0].data).metadata()).format).toBe("webp")
    await expect(sharpEncoder(Buffer.from("not an image"))).rejects.toThrow()
  })
})

describe("own image paths (B169-11)", () => {
  it("relative paths are ours; protocol-relative, absolute and traversal are not", () => {
    expect(isOwnImagePath("/demo/mug.svg")).toBe(true)
    expect(isOwnImagePath("/static/mirror/a.webp")).toBe(true)
    expect(isOwnImagePath("//cdn.example/a.jpg")).toBe(false)
    expect(isOwnImagePath("https://cdn.example/a.jpg")).toBe(false)
    expect(isOwnImagePath("/static/../etc/x")).toBe(false)
    expect(isOwnImagePath("/demo/x.svg")).toBe(true)
    for (const bad of [
      "/\\evil.example/a.jpg",
      "/\\\\evil",
      "/%5Cevil",
      "/%5cevil",
      "/\t/evil",
      "/ /evil",
      "/\u0000x",
      "/%2e%2e/x",
      "",
    ]) {
      expect(isOwnImagePath(bad)).toBe(false)
    }
  })
  it("the import mirror keeps own paths and drops an unreachable supplier URL", async () => {
    const mirror = imageMirrorFor(
      "t",
      { IMAGE_MIRROR_SOURCE_HOSTS: "" },
      () => {}
    )
    expect(
      await mirror(["/demo/mug.svg", "https://sup.example/a.jpg"])
    ).toEqual(["/demo/mug.svg"])
  })
})
