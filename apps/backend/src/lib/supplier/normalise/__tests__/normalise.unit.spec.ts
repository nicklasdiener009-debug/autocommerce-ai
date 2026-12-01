import {
  attributeKey,
  changeBasisPoints,
  convertQuantity,
  formatMinor,
  normaliseAttributes,
  normaliseCurrency,
  normaliseQuantity,
  normaliseStock,
  normaliseText,
  NormaliseError,
  parseMoney,
  specSlug,
  stripHtml,
  tryParseMoney,
  validateGtin,
  validateMoney,
  attempt,
} from ".."

const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    if (e instanceof NormaliseError) return e.code
    throw e
  }
  return "no error"
}

describe("text (section 6.1)", () => {
  it("collapses whitespace, trims and NFC-normalises", () => {
    expect(normaliseText("  Tee\t  Becher \n rot ").value).toBe(
      "Tee Becher rot"
    )
    expect(normaliseText("Café").value).toBe("Café")
  })
  it("keeps at most one blank line in descriptions", () => {
    expect(
      normaliseText("a\r\n\r\n\r\n\r\nb  \n c", { multiline: true }).value
    ).toBe("a\n\nb\nc")
  })
  it("removes control, zero-width and bidi characters", () => {
    expect(normaliseText("a\u0000b​c‮d\u0007").value).toBe("abcd")
  })
  it("treats empty after normalisation as absent", () => {
    expect(normaliseText(" \n\t ").value).toBeUndefined()
    expect(normaliseText("<p> </p>").value).toBeUndefined()
  })
  it("refuses lone surrogates and replacement characters", () => {
    expect(code(() => normaliseText("a\uD800b"))).toBe("invalid_encoding")
    expect(code(() => normaliseText("a\uDC00"))).toBe("invalid_encoding")
    expect(code(() => normaliseText("bad � byte"))).toBe("invalid_encoding")
  })
  it("refuses oversized raw text and non-text", () => {
    expect(code(() => normaliseText("x".repeat(200_001)))).toBe("too_long")
    expect(code(() => normaliseText(5 as any))).toBe("schema_invalid")
  })
  it("cuts at a word boundary with a warning", () => {
    const r = normaliseText("alpha beta gamma delta", { max: 13 })
    expect(r.value).toBe("alpha beta")
    expect(r.warnings).toEqual(["truncated"])
    expect(r.original_length).toBe(22)
    expect(normaliseText("abcdefghij", { max: 4 }).value).toBe("abcd")
  })
  it("never splits a surrogate pair when cutting", () => {
    const r = normaliseText("ab\u{1F600}", { max: 3 })
    expect(r.value).toBe("ab")
  })
  it("strips HTML: scripts removed, block tags to newlines, entities decoded", () => {
    const html =
      '<p>Gro&szlig;e <b>Tasse</b></p><script>alert("x")</script><ul><li>rot &amp; blau</li></ul><!-- c -->'
    expect(normaliseText(html, { multiline: true }).value).toBe(
      "Große Tasse\n\nrot & blau"
    )
    expect(normaliseText(html).value).toBe("Große Tasse rot & blau")
    expect(stripHtml("<style>p{}</style>ok")).toBe(" ok")
    expect(stripHtml("unclosed <script>evil")).toBe("unclosed  ")
  })
  it("decodes numeric entities but never smuggles controls", () => {
    expect(normaliseText("&#65;&#x42;&#0;&#x202E;&#9;c").value).toBe("AB c")
    expect(normaliseText("&#55296;x").value).toBe("x")
    // AG8-03: U+FFFD is never produced, so n(n(x)) = n(x) holds
    const fffd = normaliseText("Bad &#65533; &#xFFFD;char").value!
    expect(fffd).toBe("Bad char")
    expect(normaliseText(fffd).value).toBe(fffd)
    expect(normaliseText("&unknown; stays").value).toBe("&unknown; stays")
    // Found by the property tests: names must not resolve through Object.prototype.
    expect(normaliseText("&constructor; &toString;").value).toBe(
      "&constructor; &toString;"
    )
  })
  it("reaches a fixed point for escaped markup", () => {
    expect(normaliseText("&amp;lt;b&amp;gt;bold").value).toBe("bold")
    expect(normaliseText("5 < 6 and 7 > 3").value).toBe("5 < 6 and 7 > 3")
  })
  it("refuses markup nested too deeply", () => {
    expect(code(() => normaliseText("&" + "amp;".repeat(40) + "lt;"))).toBe(
      "invalid_encoding"
    )
  })
})

describe("money (section 6.3)", () => {
  const dot = { decimal_separator: "." as const }
  const de = {
    decimal_separator: "," as const,
    thousands_separator: "." as const,
  }
  it("parses into integer minor units", () => {
    expect(parseMoney("12.95", "EUR", dot)).toEqual({
      currency: "EUR",
      amount_minor: "1295",
    })
    expect(parseMoney("12.9", "EUR", dot).amount_minor).toBe("1290")
    expect(parseMoney("12", "EUR", dot).amount_minor).toBe("1200")
    expect(parseMoney("1.234,50", "EUR", de).amount_minor).toBe("123450")
    expect(parseMoney("1234,50", "EUR", de).amount_minor).toBe("123450")
    expect(
      parseMoney("1 234,50", "EUR", {
        decimal_separator: ",",
        thousands_separator: " ",
      }).amount_minor
    ).toBe("123450")
    expect(
      parseMoney("1 234,50", "EUR", {
        decimal_separator: ",",
        thousands_separator: " ",
      }).amount_minor
    ).toBe("123450")
  })
  it("uses the currency's minor digits", () => {
    expect(
      parseMoney("1500", "JPY", { ...dot, allowed_currencies: ["JPY"] })
        .amount_minor
    ).toBe("1500")
    expect(
      code(() =>
        parseMoney("15.5", "JPY", { ...dot, allowed_currencies: ["JPY"] })
      )
    ).toBe("invalid_amount")
    expect(
      parseMoney("1.234", "KWD", { ...dot, allowed_currencies: ["KWD"] })
        .amount_minor
    ).toBe("1234")
  })
  it("rejects malformed, zero, negative, exponent and over-bound amounts", () => {
    for (const t of [
      "",
      "abc",
      "-1.00",
      "+1",
      "1e3",
      "0",
      "0.00",
      "1.999",
      "12,95",
      ".5",
      "5.",
      "1.234.5",
      "10000000.01",
      "Infinity",
      "NaN",
    ])
      expect(code(() => parseMoney(t, "EUR", dot))).toBe("invalid_amount")
    expect(parseMoney("10000000.00", "EUR", dot).amount_minor).toBe(
      "1000000000"
    )
    expect(code(() => parseMoney("1.23", "EUR", de))).toBe("invalid_amount")
    expect(code(() => parseMoney("1,234.5", "EUR", dot))).toBe("invalid_amount")
    expect(
      code(() =>
        parseMoney("1.00", "EUR", {
          decimal_separator: ".",
          thousands_separator: ".",
        })
      )
    ).toBe("invalid_amount")
    expect(code(() => parseMoney(12 as any, "EUR", dot))).toBe("invalid_amount")
  })
  it("validates currencies: ISO list, upper case, configured", () => {
    expect(normaliseCurrency("EUR")).toBe("EUR")
    expect(code(() => normaliseCurrency("eur"))).toBe("invalid_currency")
    expect(code(() => normaliseCurrency("XYZ", ["XYZ"]))).toBe(
      "invalid_currency"
    )
    expect(code(() => normaliseCurrency("USD"))).toBe("invalid_currency")
    expect(normaliseCurrency("USD", ["USD"])).toBe("USD")
    expect(code(() => normaliseCurrency(undefined))).toBe("invalid_currency")
  })
  it("validates canonical Money and formats it back", () => {
    expect(validateMoney({ currency: "EUR", amount_minor: "0095" })).toEqual({
      currency: "EUR",
      amount_minor: "95",
    })
    expect(
      code(() => validateMoney({ currency: "EUR", amount_minor: "12.5" }))
    ).toBe("invalid_amount")
    expect(
      code(() => validateMoney({ currency: "EUR", amount_minor: "0" }))
    ).toBe("invalid_amount")
    expect(
      code(() => validateMoney({ currency: "EUR", amount_minor: 5 as any }))
    ).toBe("invalid_amount")
    expect(formatMinor({ currency: "EUR", amount_minor: "5" })).toBe("0.05")
    expect(formatMinor({ currency: "JPY", amount_minor: "5" })).toBe("5")
  })
  it("computes basis-point changes as integers", () => {
    const m = (a: string) => ({ currency: "EUR", amount_minor: a })
    expect(changeBasisPoints(m("1000"), m("1100"))).toBe(1000)
    expect(changeBasisPoints(m("1000"), m("999"))).toBe(-10)
    expect(
      code(() =>
        changeBasisPoints(m("1"), { currency: "USD", amount_minor: "1" })
      )
    ).toBe("invalid_currency")
  })
  it("tryParseMoney and attempt return outcomes", () => {
    expect(tryParseMoney("1.00", "EUR", dot)).toEqual({
      ok: true,
      value: { currency: "EUR", amount_minor: "100" },
      warnings: [],
    })
    expect(tryParseMoney("x", "EUR", dot)).toMatchObject({
      ok: false,
      code: "invalid_amount",
    })
    expect(() =>
      attempt(() => {
        throw new TypeError("boom")
      })
    ).toThrow(TypeError)
  })
})

describe("GTIN", () => {
  it("accepts valid GTIN-8/12/13/14 and normalises to 14 digits", () => {
    expect(validateGtin("4006381333931")).toEqual({
      ok: true,
      gtin: "4006381333931",
      gtin14: "04006381333931",
    })
    expect(validateGtin("96385074")).toMatchObject({
      ok: true,
      gtin14: "00000096385074",
    })
    expect(validateGtin("036000291452")).toMatchObject({
      ok: true,
      gtin14: "00036000291452",
    })
    expect(validateGtin(" 4006381-333931 ")).toMatchObject({
      ok: true,
      gtin: "4006381333931",
    })
  })
  it("rejects bad check digits, lengths, letters and all-zero codes", () => {
    expect(validateGtin("4006381333932")).toEqual({
      ok: false,
      reason: "check_digit",
    })
    expect(validateGtin("400638133393")).toMatchObject({ ok: false })
    expect(validateGtin("12345")).toEqual({ ok: false, reason: "length" })
    expect(validateGtin("40063813339a1")).toEqual({
      ok: false,
      reason: "format",
    })
    expect(validateGtin("0000000000000")).toEqual({ ok: false, reason: "zero" })
    expect(validateGtin(4006381333931 as any)).toEqual({
      ok: false,
      reason: "format",
    })
  })
})

describe("stock (section 6.4)", () => {
  const map = {
    "auf Lager": "in_stock" as const,
    "Nicht lieferbar": "out_of_stock" as const,
  }
  it("maps supplier words case-insensitively", () => {
    expect(normaliseStock("AUF  lager", "5", map)).toEqual({
      stock_state: "in_stock",
      quantity: 5,
      warnings: [],
    })
    expect(normaliseStock("preorder", undefined)).toEqual({
      stock_state: "preorder",
      warnings: [],
    })
  })
  it("missing state and quantity is unknown, never unlimited", () => {
    expect(normaliseStock(undefined, undefined)).toEqual({
      stock_state: "unknown",
      warnings: [],
    })
    expect(normaliseStock("", "")).toEqual({
      stock_state: "unknown",
      warnings: [],
    })
  })
  it("derives the state from a quantity only when no state is given", () => {
    expect(normaliseStock(undefined, 3).stock_state).toBe("in_stock")
    expect(normaliseStock(null, 0).stock_state).toBe("out_of_stock")
  })
  it("unmapped words are unknown with a warning", () => {
    expect(normaliseStock("vielleicht", 4)).toEqual({
      stock_state: "unknown",
      quantity: 4,
      warnings: ["unmapped_stock_state"],
    })
  })
  it("rejects invalid quantities and conflicting stock", () => {
    expect(Object.is(normaliseQuantity(-0), 0)).toBe(true)
    for (const q of [-1, 1.5, 1_000_001, "1.0", "-2", "abc", NaN, {}])
      expect(code(() => normaliseQuantity(q))).toBe("invalid_quantity")
    expect(normaliseQuantity(1_000_000)).toBe(1_000_000)
    expect(code(() => normaliseStock("out_of_stock", 2))).toBe(
      "conflicting_stock"
    )
    expect(normaliseStock("out_of_stock", 0).quantity).toBe(0)
    expect(code(() => normaliseStock(5 as any, 1))).toBe("invalid_quantity")
  })
})

describe("attributes (section 6.2)", () => {
  it("maps synonyms and configured names to the fixed vocabulary", () => {
    expect(attributeKey("Farbe")).toBe("colour")
    expect(attributeKey(" Maat ")).toBe("size")
    expect(attributeKey("Bezug", { bezug: "material" })).toBe("material")
    expect(attributeKey("Akku", { akku: "Battery Type" })).toBe(
      "spec:battery-type"
    )
    expect(attributeKey("spec:already-ok")).toBe("spec:already-ok")
    expect(attributeKey("Wasserdichtigkeit")).toBe("spec:wasserdichtigkeit")
    expect(attributeKey("constructor")).toBe("spec:constructor")
    expect(attributeKey("__proto__")).toBe("spec:proto")
  })
  it("slugs keys deterministically, hashing names without ASCII", () => {
    expect(specSlug("Größe XL")).toBe("grosse-xl")
    expect(specSlug("容量")).toMatch(/^x[0-9a-f]{8}$/)
    expect(specSlug("容量")).toBe(specSlug("容量"))
  })
  it("converts units with bigint arithmetic and keeps the original", () => {
    expect(convertQuantity("1,5 kg")).toEqual({ value: "1500", unit: "g" })
    expect(convertQuantity("12.5cm")).toEqual({ value: "125", unit: "mm" })
    expect(convertQuantity("0,75 l")).toEqual({ value: "750", unit: "ml" })
    expect(convertQuantity("1.2345 g")).toEqual({ value: "1.235", unit: "g" })
    expect(convertQuantity("3 mg")).toEqual({ value: "0.003", unit: "g" })
    expect(convertQuantity("12", "cm")).toEqual({ value: "120", unit: "mm" })
    expect(convertQuantity("12 inch")).toBeNull()
    expect(convertQuantity("about 12 cm")).toBeNull()
    const r = normaliseAttributes([
      { name: "Gewicht", value: "1,5 kg" },
      { name: "Farbe", value: " <b>Rot</b> " },
      { name: "Breite", value: "2 l" },
      { name: "Farbe", value: "Rot" },
      { name: "Leer", value: " " },
    ])
    expect(r.attributes).toEqual([
      { key: "weight", value: "1500", unit: "g", original: "1,5 kg" },
      { key: "colour", value: "Rot", original: " <b>Rot</b> " },
      { key: "width", value: "2 l", original: "2 l" },
    ])
    expect(r.warnings).toEqual(["attribute_unit_mismatch", "empty_attribute"])
  })
  it("AG8-01: separators follow the supplier format; ambiguous numbers stay text", () => {
    const de = {
      decimal_separator: "," as const,
      thousands_separator: "." as const,
    }
    const en = {
      decimal_separator: "." as const,
      thousands_separator: "," as const,
    }
    expect(convertQuantity("1.500 g", undefined, de)).toEqual({
      value: "1500",
      unit: "g",
    })
    expect(convertQuantity("1,500 g", undefined, de)).toEqual({
      value: "1.5",
      unit: "g",
    })
    expect(convertQuantity("1.500 g", undefined, en)).toEqual({
      value: "1.5",
      unit: "g",
    })
    expect(convertQuantity("1,500 g", undefined, en)).toEqual({
      value: "1500",
      unit: "g",
    })
    expect(
      convertQuantity("1 500 g", undefined, {
        decimal_separator: ",",
        thousands_separator: " ",
      })
    ).toEqual({ value: "1500", unit: "g" })
    expect(convertQuantity("1,5 kg", undefined, en)).toBeNull()
    expect(convertQuantity("1.500 g")).toBe("ambiguous")
    expect(convertQuantity("1,500 g")).toBe("ambiguous")
    const r = normaliseAttributes([{ name: "Gewicht", value: "1.500 g" }])
    expect(r.attributes).toEqual([
      { key: "weight", value: "1.500 g", original: "1.500 g" },
    ])
    expect(r.warnings).toEqual(["attribute_number_ambiguous"])
    expect(
      normaliseAttributes(
        [{ name: "Gewicht", value: "1.500 g" }],
        {},
        { format: de }
      ).attributes[0]
    ).toMatchObject({ value: "1500", unit: "g" })
  })
  it("AG8-02: only measure keys and spec:* keys are converted", () => {
    const r = normaliseAttributes([
      { name: "Größe", value: "18 M" },
      { name: "Modell", value: "5 l" },
      { name: "Volumen", value: "5 l" },
    ])
    expect(r.attributes).toEqual([
      { key: "size", value: "18 M", original: "18 M" },
      { key: "model", value: "5 l", original: "5 l" },
      { key: "spec:volumen", value: "5000", unit: "ml", original: "5 l" },
    ])
  })
  it("canonical mode converts only values with their own unit, with . decimals", () => {
    const r = normaliseAttributes(
      [
        { name: "weight", value: "1.5", unit: "g", original: "1,5 g" },
        { name: "weight", value: "2 kg", original: "2 kg" },
        { name: "weight", value: "x", unit: "g", original: "x g" },
      ],
      {},
      { canonical: true }
    )
    expect(r.attributes).toEqual([
      { key: "weight", value: "1.5", unit: "g", original: "1,5 g" },
      { key: "weight", value: "2 kg", original: "2 kg" },
      { key: "weight", value: "x", original: "x g" },
    ])
  })
  it("re-normalising its own output changes nothing", () => {
    const once = normaliseAttributes([
      { name: "Länge", value: "1,25 m" },
      { name: "Material", value: "Steingut" },
    ]).attributes
    const twice = normaliseAttributes(
      once.map((a) => ({
        name: a.key,
        value: a.value,
        unit: a.unit,
        original: a.original,
      })),
      {},
      { canonical: true }
    ).attributes
    expect(twice).toEqual(once)
  })
  it("rejects malformed lists", () => {
    expect(code(() => normaliseAttributes("x" as any))).toBe("schema_invalid")
    expect(
      code(() => normaliseAttributes([{ name: "a", value: 3 as any }]))
    ).toBe("schema_invalid")
    expect(
      code(() =>
        normaliseAttributes(
          Array.from({ length: 101 }, () => ({ name: "a", value: "b" }))
        )
      )
    ).toBe("too_long")
  })
})
