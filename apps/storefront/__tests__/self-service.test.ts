import { describe, expect, it } from "vitest"
import {
  buildServiceBody,
  outcomeFromResponse,
  outcomeText,
  parseServiceForm,
} from "@/lib/self-service"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"

const form = (v: Record<string, string>) => new Map(Object.entries(v))

describe("parseServiceForm", () => {
  it("accepts an order proof and lowercases the e-mail", () => {
    const p = parseServiceForm(
      "cancel",
      form({ display_id: " #1042 ", email: " A@B.nl ", reason: "changed_mind" })
    )
    expect(p.fieldErrors).toEqual({})
    expect(p.display_id).toBe(1042)
    expect(p.email).toBe("a@b.nl")
  })
  it("reports required and invalid fields", () => {
    expect(parseServiceForm("return", form({})).fieldErrors).toEqual({
      display_id: "required",
      email: "required",
    })
    expect(
      parseServiceForm("return", form({ display_id: "12ab", email: "x" }))
        .fieldErrors
    ).toEqual({ display_id: "invalid_order_number", email: "invalid_email" })
  })
  it("falls back to 'other' for an unknown reason", () => {
    const p = parseServiceForm(
      "cancel",
      form({ display_id: "1", email: "a@b.nl", reason: "damaged" })
    )
    expect(p.reason).toBe("other")
  })
  it("privacy needs a kind and no order number", () => {
    expect(
      parseServiceForm("privacy", form({ email: "a@b.nl" })).fieldErrors
    ).toEqual({ kind: "required" })
    expect(
      parseServiceForm("privacy", form({ email: "a@b.nl", kind: "deletion" }))
        .fieldErrors
    ).toEqual({})
  })
})

describe("buildServiceBody", () => {
  const parsed = parseServiceForm(
    "cancel",
    form({ display_id: "7", email: "a@b.nl", reason: "changed_mind" })
  )
  it("sends order proof with token only when both are present", () => {
    expect(buildServiceBody("cancel", parsed, {}, "nl")).toEqual({
      order: { display_id: 7, email: "a@b.nl" },
      reason: "changed_mind",
      language: "nl",
    })
    expect(
      buildServiceBody(
        "cancel",
        parsed,
        { orderRef: "r".repeat(20), token: "t" },
        "nl"
      )
    ).toEqual({
      order: {
        display_id: 7,
        email: "a@b.nl",
        order_ref: "r".repeat(20),
        token: "t",
      },
      reason: "changed_mind",
      language: "nl",
    })
    expect(
      buildServiceBody("cancel", parsed, { orderRef: "r".repeat(20) }, "nl")
    ).toEqual({
      order: { display_id: 7, email: "a@b.nl" },
      reason: "changed_mind",
      language: "nl",
    })
  })
  it("return uses reason_code, privacy sends language and market", () => {
    const r = parseServiceForm(
      "return",
      form({ display_id: "7", email: "a@b.nl", reason: "damaged" })
    )
    expect(buildServiceBody("return", r, {}, "de")).toMatchObject({
      reason_code: "damaged",
    })
    const p = parseServiceForm(
      "privacy",
      form({ email: "a@b.nl", kind: "access" })
    )
    expect(buildServiceBody("privacy", p, {}, "de")).toEqual({
      kind: "access",
      email: "a@b.nl",
      language: "de",
      market: "de",
    })
  })
})

describe("outcomes", () => {
  it("maps backend answers", () => {
    expect(outcomeFromResponse({ ok: true, status: 202, code: null })).toBe(
      "received"
    )
    expect(
      outcomeFromResponse({ ok: false, status: 404, code: "not_found" })
    ).toBe("not_found")
    expect(
      outcomeFromResponse({ ok: false, status: 429, code: "rate_limited" })
    ).toBe("rate_limited")
    expect(
      outcomeFromResponse({ ok: false, status: 409, code: "not_cancellable" })
    ).toBe("not_cancellable")
    expect(
      outcomeFromResponse({
        ok: false,
        status: 409,
        code: "return_already_requested",
      })
    ).toBe("already_requested")
    expect(
      outcomeFromResponse({ ok: false, status: 400, code: "invalid_request" })
    ).toBe("invalid")
    expect(
      outcomeFromResponse({
        ok: false,
        status: 400,
        code: "store_scope_required",
      })
    ).toBe("unavailable")
  })
  it("uses one identical not-found text per language", () => {
    for (const d of [nl, de]) {
      expect(outcomeText("cancel", "not_found", d.service.outcomes)).toBe(
        outcomeText("return", "not_found", d.service.outcomes)
      )
    }
  })
})
