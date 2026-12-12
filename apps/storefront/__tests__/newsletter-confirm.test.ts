import { afterEach, describe, expect, it, vi } from "vitest"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import {
  confirmNewsletter,
  readConfirmParams,
  readConfirmState,
} from "@/lib/newsletter-confirm"

const good = {
  store: "sc_01ABC",
  subject: `msub_${"a".repeat(64)}`,
  token: "t".repeat(32),
}

afterEach(() => vi.unstubAllGlobals())

function backend(status: number, body: unknown = {}) {
  const fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      })
  )
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

describe("readConfirmParams", () => {
  it("accepts a well-formed link", () => {
    expect(readConfirmParams(good)).toEqual(good)
  })
  it.each([
    ["no store", { ...good, store: undefined }],
    ["bad store", { ...good, store: "../x" }],
    ["bad subject (an address)", { ...good, subject: "a@b.nl" }],
    ["short token", { ...good, token: "short" }],
    ["long token", { ...good, token: "t".repeat(201) }],
    ["repeated param", { ...good, token: ["a".repeat(20), "b".repeat(20)] }],
  ])("refuses %s", (_name, query) => {
    expect(readConfirmParams(query)).toBeNull()
  })
})

describe("readConfirmState", () => {
  it("only knows the four states", () => {
    expect(readConfirmState("success")).toBe("success")
    expect(readConfirmState("expired")).toBeNull()
    expect(readConfirmState(undefined)).toBeNull()
  })
})

describe("confirmNewsletter", () => {
  it("posts the three fields to the store route and maps 200 to success", async () => {
    const f = backend(200, { status: "confirmed" })
    expect(await confirmNewsletter(good)).toBe("success")
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/\/store\/ac\/marketing\/consent\/confirm$/)
    expect(JSON.parse(init.body as string)).toEqual({
      store_id: good.store,
      subject_key: good.subject,
      token: good.token,
    })
  })
  it("maps the generic 400 to invalid", async () => {
    backend(400, { code: "confirmation_failed", message: "x" })
    expect(await confirmNewsletter(good)).toBe("invalid")
  })
  it("maps 429 to rate_limited and 5xx to unavailable", async () => {
    backend(429, { code: "rate_limited" })
    expect(await confirmNewsletter(good)).toBe("rate_limited")
    backend(503)
    expect(await confirmNewsletter(good)).toBe("unavailable")
  })
})

describe("newsletter copy", () => {
  it("is complete and never mentions an address field", () => {
    for (const d of [nl, de]) {
      for (const v of Object.values(d.newsletter)) {
        expect(v.length).toBeGreaterThan(0)
        expect(v).not.toMatch(/@|\{/)
      }
    }
  })
})
