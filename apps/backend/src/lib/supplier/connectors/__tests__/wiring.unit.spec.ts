import {
  ConnectorError,
  SUPPLIER_ID,
  type SupplierConfig,
} from "../../contract"
import { checkTarget, supplierHostsOf } from "../../http"
import {
  createConnectorContext,
  createRecordMapper,
  createSecretResolver,
  defaultNormalisingHooks,
  connectorFor,
  isSupplierSecretRef,
  secretRefPrefix,
} from ".."
import { acmeStockPriceSupplier, acmeTestSupplier } from "../examples/acme-test"

/**
 * Review fixes for PR #50: AG8-30 (no RAW values past the mapper; default
 * hooks on AG-004-04's real exports), AG8-31/AG8-32 and security review L1
 * (secret refs and hosts bound to the supplier), L5 (credential-like next
 * links refused).
 */

const observed = "2026-12-01T10:00:00.000Z"
const ctxOf = (supplier: SupplierConfig) => ({
  supplier,
  run_id: "ssrun_w",
  observed_at: observed,
})
const mapper = createRecordMapper(
  defaultNormalisingHooks({ CATALOGUE_IMAGE_HOSTS: "img.example.test" })
)

describe("default normalising hooks (AG8-30)", () => {
  const supplier = acmeTestSupplier("https://api.acme.example.test")

  it("product: money parsed with the supplier's ',' decimal separator, text and attributes normalised", () => {
    const r = mapper.product(
      {
        position: 3,
        data: {
          product_id: "ACME-P1",
          name_de: "  Testprodukt\u0007  <b>eins</b> ",
          brand: "Acme Test",
          images: ["https://img.example.test/acme/p1.jpg"],
          specs: { Gewicht: "1,5 kg", Material: "Baumwolle" },
          variants: [
            {
              variant_id: "ACME-P1-S",
              sku: "ACME-1-S",
              ean: "2000000000015",
              net_price: "12",
              currency: "EUR",
              availability: "auf Lager",
              qty: "7",
            },
            {
              variant_id: "ACME-P1-M",
              sku: "ACME-1-M",
              ean: "2000000000016",
              net_price: "11,90",
              currency: "EUR",
              availability: "nicht verfügbar",
              qty: 0,
            },
          ],
        },
      },
      ctxOf(supplier)
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const [s, m] = r.value.variants
    expect(s.cost).toEqual({ currency: "EUR", amount_minor: "1200" })
    expect(m.cost).toEqual({ currency: "EUR", amount_minor: "1190" })
    expect(s).toMatchObject({
      gtin: "2000000000015",
      stock_state: "in_stock",
      quantity: 7,
    })
    expect(m.gtin).toBeUndefined()
    expect(m.raw_identifiers?.gtin).toBe("2000000000016")
    expect(m.stock_state).toBe("out_of_stock")
    expect(r.value.content["de-DE"]!.title).toBe("Testprodukt eins")
    expect(r.value.attributes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "weight", value: "1500", unit: "g" }),
        expect.objectContaining({ key: "material", value: "Baumwolle" }),
      ])
    )
    expect(r.warnings).not.toContain("raw_unnormalised")
  })

  it("product: an amount in the wrong format, an image host outside the allow-list or a bad SKU is quarantined", () => {
    const base = { product_id: "ACME-P9", name_de: "X" }
    const one = (
      v: Record<string, unknown>,
      extra: Record<string, unknown> = {}
    ) =>
      mapper.product(
        {
          position: 1,
          data: { ...base, ...extra, variants: [{ variant_id: "V9", ...v }] },
        },
        ctxOf(supplier)
      )
    const codes = (r: ReturnType<typeof one>) =>
      r.ok ? [] : r.quarantine.errors.map((e) => e.code)
    expect(codes(one({ net_price: "12.50", currency: "EUR" }))).toEqual([
      "invalid_amount",
    ])
    expect(codes(one({ net_price: "0", currency: "EUR" }))).toEqual([
      "invalid_amount",
    ])
    expect(codes(one({ net_price: "1,00", currency: "USD" }))).toEqual([
      "invalid_currency",
    ])
    expect(codes(one({ sku: "bad sku!" }))).toContain("invalid_identifier")
    expect(
      codes(one({}, { images: ["https://evil.example.test/x.jpg"] }))
    ).toContain("image_not_allowed")
    const q = one({ net_price: "abc", currency: "EUR" })
    expect(!q.ok && q.quarantine).toMatchObject({
      supplier_id: "acme-test",
      external_record_id: "ACME-P9",
      position: 1,
    })
  })

  it("stock: words mapped, quantity validated, conflicting stock rejected", () => {
    const sp = acmeStockPriceSupplier("https://api.acme.example.test")
    const ok = mapper.stock(
      {
        position: 1,
        data: { variant_id: "V1", availability: "auf Lager", qty: "3" },
      },
      ctxOf(sp)
    )
    expect(ok.ok && ok.value).toMatchObject({
      stock_state: "in_stock",
      quantity: 3,
    })
    const conflict = mapper.stock(
      {
        position: 2,
        data: { variant_id: "V1", availability: "nicht verfügbar", qty: "3" },
      },
      ctxOf(sp)
    )
    expect(!conflict.ok && conflict.quarantine.errors[0].code).toBe(
      "conflicting_stock"
    )
    const tooMany = mapper.stock(
      { position: 3, data: { variant_id: "V1", qty: "2000000" } },
      ctxOf(sp)
    )
    expect(!tooMany.ok && tooMany.quarantine.errors[0].code).toBe(
      "invalid_quantity"
    )
  })

  it("cost: '12' with ',' decimal config is 1200 minor units; thousands separators only when configured", () => {
    const sp = acmeStockPriceSupplier("https://api.acme.example.test")
    const c = mapper.cost(
      {
        position: 1,
        data: { variant_id: "V1", net_price: "12", currency: "EUR" },
      },
      ctxOf(sp)
    )
    expect(c.ok && c.value).toMatchObject({
      cost: { currency: "EUR", amount_minor: "1200" },
      cost_includes_vat: false,
    })
    const big = mapper.cost(
      {
        position: 2,
        data: { variant_id: "V1", net_price: "1.234,50", currency: "EUR" },
      },
      ctxOf(sp)
    )
    expect(!big.ok && big.quarantine.errors[0].code).toBe("invalid_amount")
    const withThousands = {
      ...sp,
      mapping: { ...sp.mapping, thousands_separator: "." as const },
    }
    const ok = mapper.cost(
      {
        position: 3,
        data: { variant_id: "V1", net_price: "1.234,50", currency: "EUR" },
      },
      ctxOf(withThousands)
    )
    expect(ok.ok && ok.value.cost.amount_minor).toBe("123450")
    const dot = {
      ...sp,
      mapping: { ...sp.mapping, decimal_separator: "." as const },
    }
    const d = mapper.cost(
      {
        position: 4,
        data: { variant_id: "V1", net_price: "12", currency: "EUR" },
      },
      ctxOf(dot)
    )
    expect(d.ok && d.value.cost.amount_minor).toBe("1200")
    const missing = mapper.cost(
      { position: 5, data: { variant_id: "V1" } },
      ctxOf(sp)
    )
    expect(!missing.ok && missing.quarantine.errors[0].code).toBe(
      "missing_required"
    )
  })

  it("without hooks, or with a hook that passes RAW through, every domain returns pipeline_not_wired", () => {
    const sp = acmeStockPriceSupplier("https://api.acme.example.test")
    const none = createRecordMapper()
    const rawThrough = createRecordMapper({
      product: (p) => ({ ok: true, value: p, warnings: ["raw_unnormalised"] }),
    })
    const results = [
      none.product({ position: 1, data: { product_id: "P" } }, ctxOf(supplier)),
      none.stock({ position: 1, data: { variant_id: "V" } }, ctxOf(sp)),
      none.cost(
        { position: 1, data: { variant_id: "V", net_price: "12" } },
        ctxOf(sp)
      ),
      rawThrough.product(
        { position: 1, data: { product_id: "P" } },
        ctxOf(supplier)
      ),
    ]
    for (const r of results)
      expect(!r.ok && r.quarantine.errors[0].code).toBe("pipeline_not_wired")
  })
})

describe("secret refs bound to the supplier (AG8-31, AG8-32)", () => {
  it("builds the prefix and accepts only that supplier's names", () => {
    expect(secretRefPrefix("acme-test")).toBe("SUPPLIER_ACME_TEST__")
    expect(
      isSupplierSecretRef("acme-test", "SUPPLIER_ACME_TEST__API_KEY")
    ).toBe(true)
    for (const ref of [
      "SUPPLIER_OTHER__API_KEY",
      "SUPPLIER_ACME_TEST_API_KEY",
      "SUPPLIER_ACME_TEST__",
      "SUPPLIER_ACME_TEST___X",
      "SUPPLIER_ACME_TEST__API__KEY",
      "SUPPLIER_ACME_TEST__KEY_",
      "SUPPLIER_ACME_TEST__key",
      "SUPPLIER_API_HOSTS",
      "OTHER",
    ]) {
      expect(isSupplierSecretRef("acme-test", ref)).toBe(false)
    }
    // "acme" can never read "acme-test" refs.
    expect(isSupplierSecretRef("acme", "SUPPLIER_ACME_TEST__API_KEY")).toBe(
      false
    )
    // AG8-33: "acme--x" is not a valid id, and "acme" cannot claim its prefix.
    expect(SUPPLIER_ID.test("acme--x")).toBe(false)
    expect(SUPPLIER_ID.test("acme-")).toBe(false)
    expect(SUPPLIER_ID.test("acme")).toBe(true)
    expect(SUPPLIER_ID.test("acme-test")).toBe(true)
    // Contract v1.3 (M4): at most 36 characters, so "sup-<id>" fits in 40.
    expect(SUPPLIER_ID.test("a".repeat(36))).toBe(true)
    expect(SUPPLIER_ID.test("a".repeat(37))).toBe(false)
    expect(SUPPLIER_ID.test(`${"a".repeat(17)}-${"b".repeat(18)}`)).toBe(true)
    expect(SUPPLIER_ID.test("a")).toBe(false)
    expect(isSupplierSecretRef("acme", "SUPPLIER_ACME__X__API_KEY")).toBe(false)
  })

  it("the resolver refuses another supplier's or a config variable", () => {
    const env = {
      SUPPLIER_ACME_TEST__K: "a",
      SUPPLIER_OTHER__K: "b",
      SUPPLIER_API_HOSTS: "x",
    }
    const resolve = createSecretResolver(env, "acme-test")
    expect(resolve("SUPPLIER_ACME_TEST__K")).toBe("a")
    expect(() => resolve("SUPPLIER_OTHER__K")).toThrow(
      expect.objectContaining({ code: "config_invalid" })
    )
    expect(() => resolve("SUPPLIER_API_HOSTS")).toThrow(
      expect.objectContaining({ code: "config_invalid" })
    )
    expect(() => createSecretResolver(env)("SUPPLIER_API_HOSTS")).toThrow(
      expect.objectContaining({ code: "config_invalid" })
    )
  })

  it("a connector context only resolves the supplier's own refs", async () => {
    const s = {
      ...acmeTestSupplier("https://api.acme.example.test"),
      auth: { method: "bearer" as const, secret_ref: "SUPPLIER_OTHER__TOKEN" },
    }
    const ctx = createConnectorContext({
      supplier: s,
      run_id: "r",
      logger: { info() {}, warn() {} },
      env: {
        SUPPLIER_OTHER__TOKEN: "t",
        SUPPLIER_API_HOSTS: "api.acme.example.test",
      },
    })
    const e = await connectorFor(s).fetchProducts!(ctx).catch((x) => x)
    expect(e).toBeInstanceOf(ConnectorError)
    expect(e.code).toBe("config_invalid")
  })
})

describe("hosts scoped per supplier (security review L1, L4, L5)", () => {
  const env = {
    SUPPLIER_API_HOSTS: "api.acme.example.test,api.other.example.test",
    SUPPLIER_FEED_HOSTS: "feeds.example.test",
  }

  it("a target must be in the env allow-list and be the supplier's own host", () => {
    const s = acmeTestSupplier("https://api.acme.example.test")
    expect(supplierHostsOf(s, "api")).toEqual(["api.acme.example.test"])
    expect(supplierHostsOf(s, "feed")).toEqual([])
    expect(
      supplierHostsOf(
        {
          feed: { kind: "https", url: "https://Feeds.example.test/a.csv" },
          mapping: {},
        },
        "feed"
      )
    ).toEqual(["feeds.example.test"])
    expect(
      supplierHostsOf(
        { feed: { kind: "https", url: "nope" }, mapping: {} },
        "feed"
      )
    ).toEqual([])
    expect(
      checkTarget("https://api.acme.example.test/v1", "api", env, [
        "api.acme.example.test",
      ]).local
    ).toBe(false)
    expect(() =>
      checkTarget("https://api.other.example.test/v1", "api", env, [
        "api.acme.example.test",
      ])
    ).toThrow(expect.objectContaining({ code: "host_not_allowed" }))
    const testEnv = { NODE_ENV: "test", SUPPLIER_TEST_ALLOW_LOCALHOST: "1" }
    expect(
      checkTarget("http://127.0.0.1:9000/v1", "api", testEnv, [
        "127.0.0.1:9000",
      ]).local
    ).toBe(true)
    expect(() =>
      checkTarget("http://127.0.0.1:9001/v1", "api", testEnv, [
        "127.0.0.1:9000",
      ])
    ).toThrow(expect.objectContaining({ code: "host_not_allowed" }))
  })

  it("production ignores the localhost flag (L4)", () => {
    for (const NODE_ENV of ["production", "development", undefined]) {
      expect(() =>
        checkTarget("http://127.0.0.1:9000/v1", "api", {
          NODE_ENV,
          SUPPLIER_TEST_ALLOW_LOCALHOST: "1",
        })
      ).toThrow(expect.objectContaining({ code: "host_not_allowed" }))
    }
  })

  it("link pagination refuses a next link with a credential-like parameter (L5)", async () => {
    const base = "https://api.acme.example.test"
    const s0 = acmeTestSupplier(base)
    const s = {
      ...s0,
      mapping: {
        ...s0.mapping,
        rest: {
          ...s0.mapping.rest!,
          pagination: { type: "link" as const, next_path: "meta.next" },
        },
      },
    }
    const http = {
      get: async () => ({
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          data: [{ product_id: "P1" }],
          meta: { next: "/v1/products?page=2&access_token=abc" },
        }),
        url: `${base}/v1/products`,
      }),
    }
    const ctx = {
      ...createConnectorContext({
        supplier: s,
        run_id: "r",
        logger: { info() {}, warn() {} },
        env: { SUPPLIER_ACME_TEST__API_KEY: "k" },
      }),
      http,
    }
    const e = await connectorFor(s).fetchProducts!(ctx).catch((x) => x)
    expect(e.code).toBe("invalid_response")
  })
})
