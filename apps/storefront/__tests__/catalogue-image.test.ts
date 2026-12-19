import { describe, expect, it } from "vitest"
import { buildImageConfig } from "@/next.config"
import { toImageSrc } from "@/lib/catalogue-image"
import { parseImageHosts, toRemotePatterns } from "@/lib/image-hosts"

describe("parseImageHosts", () => {
  it("treats unset and empty as no hosts", () => {
    expect(parseImageHosts(undefined)).toEqual([])
    expect(parseImageHosts("")).toEqual([])
    expect(parseImageHosts(" , ")).toEqual([])
  })

  it("trims, lower-cases and de-duplicates valid hosts", () => {
    expect(
      parseImageHosts(" CDN.Example.com,img.example.org,cdn.example.com ")
    ).toEqual(["cdn.example.com", "img.example.org"])
    expect(parseImageHosts("xn--bcher-kva.example")).toEqual([
      "xn--bcher-kva.example",
    ])
  })

  it.each([
    "https://cdn.example.com",
    "//cdn.example.com",
    "cdn.example.com/images",
    "cdn.example.com:8443",
    "user@cdn.example.com",
    "cdn.example.com?x=1",
    "*.example.com",
    "**.example.com",
    "localhost",
    "img.localhost",
    "127.0.0.1",
    "10.0.0.1",
    "[::1]",
    "::1",
    "2130706433",
    "0x7f.1",
    "example",
    "bücher.example",
    "-bad.example.com",
    "bad..example.com",
    "exa mple.com",
  ])("rejects %s with a message naming the variable", (entry) => {
    expect(() => parseImageHosts(`cdn.example.com,${entry}`)).toThrow(
      /CATALOGUE_IMAGE_HOSTS: invalid entry/
    )
  })
})

describe("next config images", () => {
  it("allows nothing remote when empty or unset", () => {
    for (const raw of [undefined, ""]) {
      const { hosts, images } = buildImageConfig(raw)
      expect(hosts).toEqual([])
      expect(images.remotePatterns).toEqual([])
    }
  })

  it("builds exact https host patterns with the safe optimizer options", () => {
    const { images } = buildImageConfig("cdn.example.com,img.example.org")
    expect(images.remotePatterns).toEqual([
      {
        protocol: "https",
        hostname: "cdn.example.com",
        port: "",
        pathname: "/**",
        search: "",
      },
      {
        protocol: "https",
        hostname: "img.example.org",
        port: "",
        pathname: "/**",
        search: "",
      },
    ])
    expect(images.dangerouslyAllowSVG).toBe(false)
    expect(images.dangerouslyAllowLocalIP).toBe(false)
    expect(images.maximumRedirects).toBe(0)
    expect(images.maximumResponseBody).toBeLessThanOrEqual(5 * 1024 * 1024)
    expect(toRemotePatterns(["a.example.com"])[0].hostname).not.toContain("*")
  })

  it("fails the build on an invalid entry", () => {
    expect(() => buildImageConfig("cdn.example.com,*.example.com")).toThrow(
      /invalid entry "\*\.example\.com"/
    )
  })
})

describe("toImageSrc", () => {
  const hosts = ["example.com", "xn--bcher-kva.example"]
  const ok = "https://example.com/a/b.jpg"

  it("keeps local placeholders with or without hosts", () => {
    expect(toImageSrc("/demo/mug.svg", [])).toBe("/demo/mug.svg")
    expect(toImageSrc("http://localhost:8000/demo/cap.svg", hosts)).toBe(
      "/demo/cap.svg"
    )
  })

  it("accepts allow-listed https images with an allowed extension", () => {
    for (const ext of ["jpg", "jpeg", "png", "webp", "avif", "JPG"]) {
      const url = `https://example.com/p/x.${ext}`
      expect(toImageSrc(url, hosts)).toBe(url)
    }
  })

  it("normalises host case and punycode", () => {
    expect(toImageSrc("https://EXAMPLE.com/x.png", hosts)).toBe(
      "https://example.com/x.png"
    )
    expect(toImageSrc("https://bücher.example/x.png", hosts)).toBe(
      "https://xn--bcher-kva.example/x.png"
    )
    expect(toImageSrc("https://xn--bcher-kva.example/x.png", hosts)).toBe(
      "https://xn--bcher-kva.example/x.png"
    )
  })

  it.each([
    ["no hosts configured", ok, []],
    ["lookalike prefix", "https://evil-example.com/x.jpg", ["example.com"]],
    [
      "lookalike suffix",
      "https://example.com.evil.test/x.jpg",
      ["example.com"],
    ],
    ["subdomain", "https://cdn.example.com/x.jpg", ["example.com"]],
    ["http", "http://example.com/x.jpg", ["example.com"]],
    ["port", "https://example.com:8443/x.jpg", ["example.com"]],
    [
      "default port spelled out",
      "https://example.com:443/x.jpg",
      ["example.com"],
    ],
    ["credentials", "https://user:pw@example.com/x.jpg", ["example.com"]],
    ["user only", "https://user@example.com/x.jpg", ["example.com"]],
    [
      "credential host trick",
      "https://example.com@evil.test/x.jpg",
      ["example.com"],
    ],
    ["query string", "https://example.com/x.jpg?w=1", ["example.com"]],
    ["empty query", "https://example.com/x.jpg?", ["example.com"]],
    ["fragment", "https://example.com/x.jpg#a", ["example.com"]],
    ["protocol-relative", "//example.com/x.jpg", ["example.com"]],
    ["backslash", "https://example.com\\@evil.test/x.jpg", ["example.com"]],
    ["svg", "https://example.com/x.svg", ["example.com"]],
    ["gif", "https://example.com/x.gif", ["example.com"]],
    ["no extension", "https://example.com/x", ["example.com"]],
    ["extension in directory", "https://example.com/x.jpg/y", ["example.com"]],
    ["whitespace", "https://example.com/a b.jpg", ["example.com"]],
    ["data url", "data:image/png;base64,AAAA", ["example.com"]],
    ["javascript url", "javascript:alert(1).jpg", ["example.com"]],
    ["relative path", "/uploads/x.jpg", ["example.com"]],
    [
      "remote svg named demo",
      "https://example.com/other/x.svg",
      ["example.com"],
    ],
    ["empty", "", ["example.com"]],
    ["null", null, ["example.com"]],
    ["undefined", undefined, ["example.com"]],
  ])("drops %s", (_name, url, list) => {
    expect(toImageSrc(url, list)).toBeNull()
  })

  it("never throws on garbage", () => {
    expect(toImageSrc("https://", hosts)).toBeNull()
    expect(toImageSrc("https://[::1", hosts)).toBeNull()
  })

  it("reads the build-time allow-list when no hosts are passed", () => {
    expect(toImageSrc(ok)).toBeNull()
    process.env.STOREFRONT_IMAGE_HOSTS = "example.com"
    try {
      expect(toImageSrc(ok)).toBe(ok)
    } finally {
      delete process.env.STOREFRONT_IMAGE_HOSTS
    }
  })
})

describe("toImageSrc, mirrored supplier images (B169-11)", () => {
  const h = "a".repeat(64)
  it("shows only our mirror files, as local paths", () => {
    expect(toImageSrc(`/static/mirror/${h}-480.webp`, [])).toBe(
      `/static/mirror/${h}-480.webp`
    )
    expect(
      toImageSrc(`https://shop.test/static/mirror/${h}-1200.webp`, [])
    ).toBe(`/static/mirror/${h}-1200.webp`)
  })
  it.each([
    "/static/mirror/../secret.webp",
    `/static/mirror/${"a".repeat(63)}-480.webp`,
    `/static/mirror/${"a".repeat(64)}-999.webp`,
    `/static/mirror/${"a".repeat(64)}-480.jpg`,
    "/static/mirror/x.webp",
  ])("drops %s", (u) => {
    expect(toImageSrc(u, [])).toBeNull()
  })
})
