import { describe, expect, it } from "vitest"
import {
  buildServiceBody,
  outcomeFromResponse,
  outcomeText,
  parsePickedLines,
  parseServiceForm,
  readReturnLines,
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
      outcomeFromResponse({
        ok: true,
        status: 202,
        code: null,
        data: { acknowledgement: "pending" },
      })
    ).toBe("received_ack_pending")
    expect(
      outcomeFromResponse({
        ok: true,
        status: 202,
        code: null,
        data: { acknowledgement: "sent" },
      })
    ).toBe("received")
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

describe("return picker (AG-016-06)", () => {
  it("reads picked quantities, ignores zero, junk and bad ids", () => {
    const entries: [string, unknown][] = [
      ["qty_ordli_1", "2"],
      ["qty_ordli_2", "0"],
      ["qty_ordli_3", "1.5"],
      ["qty_ordli_4", "-1"],
      ["qty_bad id", "1"],
      ["qty_ordli_5", " 3 "],
      ["email", "x@example.test"],
      ["qty_ordli_6", new Blob([])],
    ]
    expect(parsePickedLines(entries)).toEqual([
      { order_line_id: "ordli_1", quantity: 2 },
      { order_line_id: "ordli_5", quantity: 3 },
    ])
  })
  it("keeps only well-formed lines from the backend answer", () => {
    expect(
      readReturnLines({
        lines: [
          { order_line_id: "a", quantity: 2, returnable_quantity: 1 },
          { order_line_id: "b c", quantity: 1, returnable_quantity: 1 },
          { order_line_id: "d", quantity: "1", returnable_quantity: 1 },
          { order_line_id: "e", quantity: 1, returnable_quantity: -4 },
        ],
      })
    ).toEqual([
      { order_line_id: "a", quantity: 2, returnable_quantity: 1 },
      { order_line_id: "e", quantity: 1, returnable_quantity: 0 },
    ])
    expect(readReturnLines(null)).toEqual([])
  })
  it("sends lines only when some were picked", () => {
    const parsed = parseServiceForm(
      "return",
      form({ display_id: "7", email: "a@example.test", reason: "damaged" })
    )
    const whole = buildServiceBody("return", parsed, {}, "nl")
    expect(whole).not.toHaveProperty("lines")
    const part = buildServiceBody("return", parsed, {}, "nl", [
      { order_line_id: "ordli_1", quantity: 1 },
    ])
    expect(part.lines).toEqual([{ order_line_id: "ordli_1", quantity: 1 }])
  })
  it("has picker and no_items copy in nl and de", () => {
    for (const d of [nl, de]) {
      for (const k of [
        "loadItems",
        "pickerHint",
        "pickerLegend",
        "item",
      ] as const)
        expect(d.service[k].length).toBeGreaterThan(2)
      expect(d.service.pickedOf).toContain("{max}")
      expect(d.service.fieldErrors.no_items.length).toBeGreaterThan(5)
    }
  })
})

// B162-04a: online withdrawal function (§ 356a BGB, Art. 11a CRD).
describe("withdrawal function", () => {
  it("requires a name, asks no reason and builds the withdrawal body", () => {
    expect(
      parseServiceForm(
        "withdraw",
        form({ display_id: "7", email: "a@b.nl", name: "  " })
      ).fieldErrors
    ).toEqual({ name: "required" })
    const p = parseServiceForm(
      "withdraw",
      form({ display_id: "7", email: "a@b.nl", name: " Test <Person> " })
    )
    expect(p.fieldErrors).toEqual({})
    expect(p.name).toBe("Test  Person")
    expect(p.values.reason).toBeUndefined()
    expect(
      buildServiceBody("withdraw", p, {}, "de", [
        { order_line_id: "ordli_1", quantity: 1 },
      ])
    ).toEqual({
      order: { display_id: 7, email: "a@b.nl" },
      name: "Test  Person",
      language: "de",
      lines: [{ order_line_id: "ordli_1", quantity: 1 }],
    })
    expect(buildServiceBody("withdraw", p, {}, "nl")).not.toHaveProperty(
      "lines"
    )
  })
  it("labels the two steps as the law asks and confirms receipt", () => {
    expect(de.footer.withdrawLink).toBe("Vertrag widerrufen")
    expect(de.service.withdrawConfirm).toBe("Widerruf bestätigen")
    expect(nl.footer.withdrawLink).toBe("Overeenkomst herroepen")
    expect(nl.service.withdrawConfirm).toBe("Herroeping bevestigen")
    expect(outcomeText("withdraw", "received", de.service.outcomes)).toMatch(
      /Eingangsbestätigung mit Datum und Uhrzeit/
    )
  })
})
