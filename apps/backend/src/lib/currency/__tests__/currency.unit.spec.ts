import fc from "fast-check"
import {
  CURRENCY_EXPONENTS,
  SUPPORTED_CURRENCIES,
  convert,
  convertMoney,
  exponentOf,
  isRateFresh,
  isSupportedCurrency,
  parseExchangeRate,
  selectRate,
  type ConversionRounding,
  type ExchangeRate,
  type StorefrontMoney,
  type SupplierMoney,
} from ".."

const NOW = new Date("2026-12-11T12:00:00.000Z")
const rate = (patch: Partial<ExchangeRate> = {}): ExchangeRate => ({
  base: "eur",
  quote: "gbp",
  rate_ppm: 850000,
  source: "simulation",
  observed_at: "2026-12-11T11:00:00.000Z",
  version: "sim-1",
  ...patch,
})
const policy = (
  rounding: ConversionRounding = "round_half_up",
  max_age_s = 3600
) => ({
  rounding,
  max_age_s,
})

describe("currency exponents", () => {
  it("holds the contract table", () => {
    expect(CURRENCY_EXPONENTS).toEqual({
      eur: 2,
      gbp: 2,
      sek: 2,
      pln: 2,
      chf: 2,
      jpy: 0,
    })
    expect(SUPPORTED_CURRENCIES).toHaveLength(6)
  })
  it("refuses unknown currencies instead of guessing", () => {
    expect(isSupportedCurrency("usd")).toBe(false)
    expect(isSupportedCurrency("EUR")).toBe(false)
    expect(isSupportedCurrency(2)).toBe(false)
    expect(isSupportedCurrency("toString")).toBe(false)
    expect(exponentOf("jpy")).toBe(0)
    expect(() => exponentOf("usd")).toThrow("unsupported_currency")
  })
})

describe("exchange rates", () => {
  it("parses a valid rate and rejects malformed ones", () => {
    expect(parseExchangeRate(rate())).toEqual(rate())
    for (const bad of [
      { ...rate(), rate_ppm: 0 },
      { ...rate(), rate_ppm: 1.5 },
      { ...rate(), base: "usd" },
      { ...rate(), quote: "eur" },
      { ...rate(), observed_at: "yesterday" },
      { ...rate(), extra: 1 },
      { ...rate(), source: "" },
      null,
      "850000",
    ]) {
      expect(parseExchangeRate(bad)).toBeNull()
    }
  })
  it("treats the age bound as inclusive and future rates as stale", () => {
    expect(isRateFresh(rate(), NOW, 3600)).toBe(true)
    expect(isRateFresh(rate(), NOW, 3599)).toBe(false)
    expect(
      isRateFresh(rate({ observed_at: "2026-12-11T12:00:01Z" }), NOW, 3600)
    ).toBe(false)
    expect(isRateFresh({ observed_at: "nope" }, NOW, 3600)).toBe(false)
    expect(() => isRateFresh(rate(), NOW, -1)).toThrow("invalid_policy")
    expect(() => isRateFresh(rate(), new Date("x"), 1)).toThrow("invalid_now")
  })
  it("breaks equal-time ties by numeric version order", () => {
    const at = "2026-12-11T11:30:00Z"
    const v9 = rate({ observed_at: at, version: "sim-9" })
    const v10 = rate({ observed_at: at, version: "sim-10" })
    expect(selectRate([v10, v9], "eur", "gbp", NOW, 7200)).toEqual({
      rate: v10,
    })
    expect(selectRate([v9, v10], "eur", "gbp", NOW, 7200)).toEqual({
      rate: v10,
    })
  })
  describe("equal-rank rate observations", () => {
    const pick = (rows: ExchangeRate[], age = 7200) =>
      selectRate(rows, "eur", "gbp", NOW, age)
    const a = rate()
    const b = rate({
      version: "sim-01",
      observed_at: "2026-12-11T12:00:00+01:00",
    })
    const orders = (x: ExchangeRate, y: ExchangeRate, z: ExchangeRate) => [
      [x, y, z],
      [x, z, y],
      [y, x, z],
      [y, z, x],
      [z, x, y],
      [z, y, x],
    ]

    it.each([{ rate_ppm: 850001 }, { source: "other" }])(
      "refuses conflicting winners without falling back: %j",
      (change) => {
        const older = rate({
          observed_at: "2026-12-11T10:30:00Z",
          version: "sim-9",
        })
        for (const rows of orders(a, { ...b, ...change }, older)) {
          expect(pick(rows)).toEqual({ error: "rate_missing" })
        }
        expect(pick([a, { ...a, ...change }, a])).toEqual({
          error: "rate_missing",
        })
      }
    )

    it("accepts duplicates and orders equivalent spellings by raw version then timestamp", () => {
      expect(pick([a, rate()])).toEqual({ rate: a })
      const canonical = { ...b, observed_at: "2026-12-11T11:00:00Z" }
      for (const rows of orders(a, b, canonical)) {
        expect(pick(rows)).toEqual({ rate: canonical })
      }
    })

    it("ignores conflicts below the winning version or instant in any order", () => {
      const conflict = { ...b, rate_ppm: 850001 }
      for (const winner of [
        rate({ version: "sim-2" }),
        rate({ version: "sim-0", observed_at: "2026-12-11T11:01:00Z" }),
      ]) {
        for (const rows of orders(a, conflict, winner)) {
          expect(pick(rows)).toEqual({ rate: winner })
        }
      }
    })

    it("reports staleness before ambiguity for expired or future winners", () => {
      expect(pick([a, { ...b, source: "other" }], 3599)).toEqual({
        error: "rate_stale",
      })
      const future = rate({ observed_at: "2026-12-11T12:00:01Z" })
      expect(pick([future, a, { ...future, rate_ppm: 1 }])).toEqual({
        error: "rate_stale",
      })
    })
  })

  it("selects the newest valid rate of the exact pair and never inverts", () => {
    const older = rate({
      observed_at: "2026-12-11T10:00:00Z",
      rate_ppm: 840000,
      version: "a",
    })
    const newer = rate({
      observed_at: "2026-12-11T11:30:00Z",
      rate_ppm: 860000,
      version: "b",
    })
    const tie = rate({
      observed_at: "2026-12-11T11:30:00Z",
      rate_ppm: 870000,
      version: "c",
    })
    const inverse = rate({ base: "gbp", quote: "eur", rate_ppm: 1176470 })
    expect(
      selectRate(
        [older, newer, { junk: true }, inverse],
        "eur",
        "gbp",
        NOW,
        7200
      )
    ).toEqual({
      rate: newer,
    })
    expect(selectRate([tie, newer], "eur", "gbp", NOW, 7200)).toEqual({
      rate: tie,
    })
    expect(selectRate([newer, tie], "eur", "gbp", NOW, 7200)).toEqual({
      rate: tie,
    })
    expect(selectRate([newer, older], "eur", "gbp", NOW, 7200)).toEqual({
      rate: newer,
    })
    expect(selectRate([inverse], "eur", "gbp", NOW, 7200)).toEqual({
      error: "rate_missing",
    })
    expect(selectRate([], "eur", "gbp", NOW, 7200)).toEqual({
      error: "rate_missing",
    })
    // The newest rate is stale: no fallback to anything else.
    expect(selectRate([older, newer], "eur", "gbp", NOW, 60)).toEqual({
      error: "rate_stale",
    })
    expect(() => selectRate([], "eur", "gbp", NOW, 1.5)).toThrow(
      "invalid_policy"
    )
  })
})

describe("convert", () => {
  it("returns same-currency amounts unchanged without a rate", () => {
    expect(convert(1234, "eur", "eur", null, policy(), NOW)).toEqual({
      amount_minor: 1234,
      rate_version: "identity",
      rate_ppm: 1_000_000,
      rounding: "round_half_up",
    })
  })
  it("converts between two-decimal currencies with each rounding", () => {
    expect(convert(1000, "eur", "gbp", rate(), policy(), NOW)).toEqual({
      amount_minor: 850,
      rate_version: "sim-1",
      rate_ppm: 850000,
      rounding: "round_half_up",
    })
    const r = rate({ rate_ppm: 855000 })
    const at = (amount: number, mode: ConversionRounding) =>
      (
        convert(amount, "eur", "gbp", r, policy(mode), NOW) as {
          amount_minor: number
        }
      ).amount_minor
    expect([
      at(1, "round_half_up"),
      at(1, "floor"),
      at(1, "ceil"),
      at(1, "trunc"),
    ]).toEqual([1, 0, 1, 0])
    expect([
      at(-1, "round_half_up"),
      at(-1, "floor"),
      at(-1, "ceil"),
      at(-1, "trunc"),
    ]).toEqual([-1, -1, 0, 0])
  })
  it("rounds exact halves away from zero", () => {
    const r = rate({ rate_ppm: 500000 })
    expect(convert(1, "eur", "gbp", r, policy(), NOW)).toMatchObject({
      amount_minor: 1,
    })
    expect(convert(-1, "eur", "gbp", r, policy(), NOW)).toMatchObject({
      amount_minor: -1,
    })
    expect(convert(3, "eur", "gbp", r, policy(), NOW)).toMatchObject({
      amount_minor: 2,
    })
  })
  it("applies the exponent table (EUR 2, JPY 0)", () => {
    const eurJpy = rate({ quote: "jpy", rate_ppm: 160_000_000 })
    expect(convert(100, "eur", "jpy", eurJpy, policy(), NOW)).toMatchObject({
      amount_minor: 160,
    })
    expect(convert(1, "eur", "jpy", eurJpy, policy(), NOW)).toMatchObject({
      amount_minor: 2,
    })
    expect(convert(-1, "eur", "jpy", eurJpy, policy(), NOW)).toMatchObject({
      amount_minor: -2,
    })
    expect(
      convert(1, "eur", "jpy", eurJpy, policy("floor"), NOW)
    ).toMatchObject({ amount_minor: 1 })
    expect(convert(1, "eur", "jpy", eurJpy, policy("ceil"), NOW)).toMatchObject(
      { amount_minor: 2 }
    )
    expect(
      convert(1, "eur", "jpy", eurJpy, policy("trunc"), NOW)
    ).toMatchObject({ amount_minor: 1 })
    const jpyEur = rate({ base: "jpy", quote: "eur", rate_ppm: 6250 })
    expect(convert(160, "jpy", "eur", jpyEur, policy(), NOW)).toMatchObject({
      amount_minor: 100,
    })
    expect(convert(1, "jpy", "eur", jpyEur, policy(), NOW)).toMatchObject({
      amount_minor: 1,
    })
    // 10 million EUR into JPY stays exact (no float, no overflow).
    expect(
      convert(1_000_000_000, "eur", "jpy", eurJpy, policy(), NOW)
    ).toMatchObject({
      amount_minor: 1_600_000_000,
    })
  })
  it("refuses missing, mismatched and invalid rates", () => {
    expect(convert(1, "eur", "gbp", null, policy(), NOW)).toEqual({
      error: "rate_missing",
    })
    expect(convert(1, "eur", "gbp", undefined, policy(), NOW)).toEqual({
      error: "rate_missing",
    })
    expect(convert(1, "eur", "sek", rate(), policy(), NOW)).toEqual({
      error: "rate_missing",
    })
    expect(convert(1, "gbp", "eur", rate(), policy(), NOW)).toEqual({
      error: "rate_missing",
    })
    expect(
      convert(1, "eur", "gbp", { ...rate(), rate_ppm: -5 }, policy(), NOW)
    ).toEqual({
      error: "rate_missing",
    })
  })
  it("never uses a stale rate", () => {
    expect(
      convert(1, "eur", "gbp", rate(), policy("round_half_up", 3599), NOW)
    ).toEqual({
      error: "rate_stale",
    })
  })
  it("throws on invalid input", () => {
    expect(() => convert(1.5, "eur", "gbp", rate(), policy(), NOW)).toThrow(
      "invalid_money"
    )
    expect(() => convert(1, "usd", "gbp", rate(), policy(), NOW)).toThrow(
      "unsupported_currency"
    )
    expect(() =>
      convert(
        1,
        "eur",
        "gbp",
        rate(),
        { rounding: "bankers" as ConversionRounding, max_age_s: 1 },
        NOW
      )
    ).toThrow("invalid_policy")
    expect(() =>
      convert(1, "eur", "gbp", rate(), policy("floor", -1), NOW)
    ).toThrow("invalid_policy")
    expect(() =>
      convert(1, "eur", "gbp", rate(), policy(), new Date("x"))
    ).toThrow("invalid_now")
  })
  it("keeps currency roles apart at compile time", () => {
    const supplier: SupplierMoney = {
      role: "supplier",
      amount_minor: 1,
      currency: "eur",
    }
    const takesStorefront = (m: StorefrontMoney) => m.amount_minor
    // @ts-expect-error a supplier amount is not a storefront amount
    expect(takesStorefront(supplier)).toBe(1)
  })
  it("keeps currency roles explicit", () => {
    const cost: SupplierMoney = {
      role: "supplier",
      amount_minor: 1000,
      currency: "eur",
    }
    const out = convertMoney(cost, "reporting", "gbp", rate(), policy(), NOW)
    expect(out).toEqual({
      money: { role: "reporting", amount_minor: 850, currency: "gbp" },
      rate_version: "sim-1",
      rate_ppm: 850000,
      rounding: "round_half_up",
    })
    expect(
      convertMoney(cost, "storefront", "gbp", null, policy(), NOW)
    ).toEqual({ error: "rate_missing" })
  })
})

describe("convert properties", () => {
  const currencies = fc.constantFrom(...SUPPORTED_CURRENCIES)
  const amount = fc.integer({ min: -10_000_000_000, max: 10_000_000_000 })
  const ratePpm = fc.integer({ min: 1, max: 1_000_000_000 })
  const mode = fc.constantFrom<ConversionRounding>(
    "round_half_up",
    "floor",
    "ceil",
    "trunc"
  )

  const pair = fc.tuple(currencies, currencies).filter(([a, b]) => a !== b)

  it("returns an integer within one minor unit of the exact value", () => {
    fc.assert(
      fc.property(pair, amount, ratePpm, mode, ([from, to], a, ppm, m) => {
        const r = rate({ base: from, quote: to, rate_ppm: ppm })
        const out = convert(a, from, to, r, policy(m), NOW) as {
          amount_minor: number
        }
        expect(Number.isSafeInteger(out.amount_minor)).toBe(true)
        // exact value = a * ppm * 10^eTo / (10^6 * 10^eFrom)
        const num = BigInt(a) * BigInt(ppm) * 10n ** BigInt(exponentOf(to))
        const den = 1_000_000n * 10n ** BigInt(exponentOf(from))
        const diff = BigInt(out.amount_minor) * den - num
        const abs = diff < 0n ? -diff : diff
        expect(abs < den).toBe(true)
        if (m === "round_half_up") expect(abs * 2n <= den).toBe(true)
        if (m === "floor") expect(diff <= 0n).toBe(true)
        if (m === "ceil") expect(diff >= 0n).toBe(true)
      }),
      { numRuns: 500 }
    )
  })

  it("round trips through an exact inverse rate within one unit per conversion", () => {
    // rate = 2^i * 5^j divides 10^12, so the inverse rate is exact.
    const exact = fc
      .tuple(fc.integer({ min: 0, max: 12 }), fc.integer({ min: 0, max: 12 }))
      .map(([i, j]) => 2 ** i * 5 ** j)
      .filter((ppm) => ppm >= 10_000 && ppm <= 100_000_000)
    const twoDecimal = fc.constantFrom("eur", "gbp", "sek", "pln", "chf")
    fc.assert(
      fc.property(
        twoDecimal,
        twoDecimal,
        exact,
        fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
        (from, to, ppm, a) => {
          fc.pre(from !== to)
          const there = convert(
            a,
            from,
            to,
            rate({ base: from, quote: to, rate_ppm: ppm }),
            policy(),
            NOW
          ) as { amount_minor: number }
          const back = convert(
            there.amount_minor,
            to,
            from,
            rate({ base: to, quote: from, rate_ppm: 1e12 / ppm }),
            policy(),
            NOW
          ) as { amount_minor: number }
          // Error of the first conversion (<= 0.5 unit of `to`) scaled back, plus 0.5:
          // into a coarser unit the bound is one unit of that coarser currency.
          const bound = Math.ceil((0.5 * 1_000_000) / ppm + 0.5)
          expect(Math.abs(back.amount_minor - a)).toBeLessThanOrEqual(
            Math.max(2, bound)
          )
          // Into an equal or finer unit (ppm >= 10^6): within one unit per conversion.
          if (ppm >= 1_000_000)
            expect(Math.abs(back.amount_minor - a)).toBeLessThanOrEqual(2)
        }
      ),
      { numRuns: 300 }
    )
  })

  it("always refuses a rate older than max_age_s", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 86_400 }),
        fc.integer({ min: 1, max: 86_400 }),
        (maxAge, extra) => {
          const observed = new Date(
            NOW.getTime() - (maxAge + extra) * 1000
          ).toISOString()
          expect(
            convert(
              100,
              "eur",
              "gbp",
              rate({ observed_at: observed }),
              policy("round_half_up", maxAge),
              NOW
            )
          ).toEqual({ error: "rate_stale" })
        }
      )
    )
  })
})
