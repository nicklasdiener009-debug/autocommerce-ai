import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ConnectorError,
  hasPriceSource,
  hasProductSource,
  hasProductUpdateSource,
  hasStockSource,
  type ConnectorContext,
  type SafeLogger,
  type SupplierConfig,
} from "../../contract"
import { createSafeHttpClient } from "../../http"
import {
  connectorFor,
  createConnectorContext,
  createRecordMapper,
  createSecretResolver,
  decodeCursor,
  encodeCursor,
  parseCsvFeed,
  readFeedFile,
} from ".."
import { acmeStockPriceSupplier, acmeTestSupplier } from "../examples/acme-test"
import { SupplierTestServer } from "../../../../../integration-tests/fixtures/supplier-server"

const SAMPLES = join(__dirname, "../../../../scripts/supplier-samples")
const sample = (f: string) => readFileSync(join(SAMPLES, f), "utf8")
const TEST_ENV = {
  NODE_ENV: "test",
  SUPPLIER_TEST_ALLOW_LOCALHOST: "1",
  SUPPLIER_ACME_TEST__API_KEY: "zqx7",
}
const quiet: SafeLogger = { info() {}, warn() {} }
/** Identity hooks: expose the RAW structure the mapper builds (tests only). */
const rawMapper = createRecordMapper({
  product: (p) => ({ ok: true, value: p, warnings: [] }),
  stock: (o) => ({ ok: true, value: o, warnings: [] }),
  cost: (o) => ({ ok: true, value: o, warnings: [] }),
})

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return "ok"
  } catch (e) {
    if (e instanceof ConnectorError) return e.code
    throw e
  }
}

const csvSupplier = (
  over: Partial<SupplierConfig["mapping"]> = {},
  feed: SupplierConfig["feed"] = { kind: "upload" }
): SupplierConfig => {
  const base = acmeTestSupplier("https://unused.example.test")
  return {
    ...base,
    id: "acme-csv",
    integration_type: "csv_feed",
    feed,
    auth: { method: "none" },
    capabilities: { ...base.capabilities, product_updates: false },
    mapping: {
      ...base.mapping,
      rest: undefined,
      fields: {
        external_product_id: "product_id",
        external_variant_id: "variant_id",
        sku: "sku",
        gtin: "ean",
        "option.Größe": "size",
        "title.de-DE": "name_de",
        "title.nl-NL": "name_nl",
        "description.de-DE": "description_de",
        brand: "brand",
        category_ref: "category",
        images: "images",
        cost: "net_price",
        cost_currency: "currency",
        stock_state: "availability",
        quantity: "qty",
        source_updated_at: "updated_at",
      },
      ...over,
    },
  }
}

const jsonSupplier = (): SupplierConfig => {
  const base = acmeTestSupplier("https://unused.example.test")
  return {
    ...base,
    id: "acme-json",
    integration_type: "json_feed",
    auth: { method: "none" },
    capabilities: { ...base.capabilities, product_updates: false },
    mapping: {
      ...base.mapping,
      rest: undefined,
      fields: { ...base.mapping.fields, "@items": "products" },
    },
  }
}

function ctxFor(
  supplier: SupplierConfig,
  extra: Partial<ConnectorContext> = {}
): ConnectorContext {
  return {
    ...createConnectorContext({
      supplier,
      run_id: "ssrun_test",
      logger: quiet,
      env: TEST_ENV,
      now: () => new Date("2026-11-28T10:00:00Z"),
    }),
    ...extra,
  }
}

const mapCtx = (supplier: SupplierConfig) => ({
  supplier,
  run_id: "ssrun_test",
  observed_at: "2026-11-28T10:00:00.000Z",
})

describe("secret resolver", () => {
  const resolve = createSecretResolver({
    SUPPLIER_OK: "v",
    SUPPLIER_EMPTY: "",
    SUPPLIER_NL: "a\nb",
    OTHER: "x",
  })
  it("reads only SUPPLIER_* names, never echoing values", () => {
    expect(resolve("SUPPLIER_OK")).toBe("v")
    expect(() => resolve("OTHER")).toThrow(
      expect.objectContaining({ code: "config_invalid" })
    )
    expect(() => resolve("SUPPLIER_MISSING")).toThrow(
      expect.objectContaining({ code: "auth_secret_missing" })
    )
    expect(() => resolve("SUPPLIER_EMPTY")).toThrow(
      expect.objectContaining({ code: "auth_secret_missing" })
    )
    let msg = ""
    try {
      resolve("SUPPLIER_NL")
    } catch (e) {
      msg = (e as Error).message
    }
    expect(msg).not.toContain("a\nb")
  })
})

describe("csv_feed", () => {
  it("parses the sample and groups rows into products", async () => {
    const c = connectorFor(csvSupplier())
    expect(hasProductSource(c) && hasStockSource(c) && hasPriceSource(c)).toBe(
      true
    )
    expect(hasProductUpdateSource(c)).toBe(false)
    const page = await c.fetchProducts!(
      ctxFor(csvSupplier(), { upload: "﻿" + sample("acme-products.csv") })
    )
    expect(page.items).toHaveLength(2)
    const mapped = page.items.map((r) =>
      rawMapper.product(r, mapCtx(csvSupplier()))
    )
    const [p1, p2] = mapped.map((m) => (m.ok ? m.value : null))
    expect(p1!.variants.map((v) => v.external_variant_id)).toEqual([
      "ACME-P1-S",
      "ACME-P1-M",
    ])
    expect(p1!.variants[0]).toMatchObject({
      sku: "ACME-1-S",
      gtin: "2000000000015",
      options: { Größe: "S" },
      cost: { currency: "EUR", amount_minor: "11,50" },
      stock_state: "in_stock",
      quantity: 10,
    })
    expect(p2!.content["de-DE"]!.description).toBe(
      'Mit Komma, und "Anführungszeichen".'
    )
    expect(p2!.content["nl-NL"]).toBeUndefined()
    expect(p2!.variants[0].stock_state).toBe("out_of_stock")
    // Without hooks nothing RAW leaves the mapper (AG8-30).
    const unwired = createRecordMapper().product(
      page.items[0],
      mapCtx(csvSupplier())
    )
    expect(!unwired.ok && unwired.quarantine.errors[0].code).toBe(
      "pipeline_not_wired"
    )
    expect(!unwired.ok && unwired.quarantine).toMatchObject({
      external_record_id: "ACME-P1",
      position: 2,
    })
  })

  it("returns one record per row for stock and nothing after the only page", async () => {
    const s = csvSupplier({
      fields: {
        external_variant_id: "variant_id",
        stock_state: "availability",
        quantity: "qty",
        source_updated_at: "updated_at",
      },
    })
    const c = connectorFor(s)
    const ctx = ctxFor(s, { upload: sample("acme-stock.csv") })
    const page = await c.fetchStock!(ctx)
    expect(page.items).toHaveLength(3)
    const obs = rawMapper.stock(page.items[2], mapCtx(s))
    expect(obs.ok && obs.value).toMatchObject({
      external_variant_id: "ACME-P2-S",
      stock_state: "out_of_stock",
      quantity: 0,
      source_updated_at: "2026-11-20T08:02:00Z",
    })
    expect((await c.fetchStock!(ctx, "x")).items).toEqual([])
    expect((await c.fetchPrices!(ctx, "x")).items).toEqual([])
    expect((await c.fetchProducts!(ctx, "x")).items).toEqual([])
  })

  it.each([
    ["unterminated quote", 'a,b\n"x,y\n', "parse_error"],
    ["ragged row", "product_id,b\n1,2,3\n", "parse_error"],
    ["duplicate header", "product_id,product_id\n1,2\n", "parse_error"],
    ["empty header cell", "product_id,\n1,2\n", "parse_error"],
    ["no header", "", "parse_error"],
  ])("rejects malformed CSV: %s", async (_n, text, code) => {
    expect(await codeOf(Promise.resolve().then(() => parseCsvFeed(text)))).toBe(
      code
    )
  })

  it("rejects a feed without mapped columns, an empty feed, invalid UTF-8 and missing upload", async () => {
    const s = csvSupplier()
    const c = connectorFor(s)
    expect(
      await codeOf(c.fetchProducts!(ctxFor(s, { upload: "x,y\n1,2\n" })))
    ).toBe("parse_error")
    const header = sample("acme-products.csv").split("\n")[0] + "\n"
    expect(await codeOf(c.fetchProducts!(ctxFor(s, { upload: header })))).toBe(
      "empty_feed"
    )
    const valid = csvSupplier({ empty_feed_valid: true })
    expect(
      (
        await connectorFor(valid).fetchProducts!(
          ctxFor(valid, { upload: header })
        )
      ).items
    ).toEqual([])
    expect(await codeOf(c.fetchProducts!(ctxFor(s)))).toBe("config_invalid")
    expect(
      await codeOf(
        c.fetchProducts!(ctxFor(s, { upload: "x".repeat(5 * 1024 * 1024 + 1) }))
      )
    ).toBe("too_large")
  })

  it("validates the connection without returning data", async () => {
    const s = csvSupplier()
    const ok = await connectorFor(s).validateConnection(
      ctxFor(s, { upload: sample("acme-products.csv") })
    )
    expect(ok).toMatchObject({ ok: true })
    const bad = await connectorFor(s).validateConnection(
      ctxFor(s, { upload: "a\n1\n" })
    )
    expect(bad).toMatchObject({ ok: false, code: "parse_error" })
    const declared = {
      ...s,
      capabilities: { ...s.capabilities, product_updates: true },
    }
    expect(
      await connectorFor(declared).validateConnection(ctxFor(declared))
    ).toMatchObject({ ok: false, code: "capability_missing" })
  })
})

describe("file feeds (SUPPLIER_FEED_DIR)", () => {
  const root = mkdtempSync(join(tmpdir(), "supplier-feeds-"))
  const outside = mkdtempSync(join(tmpdir(), "supplier-outside-"))
  mkdirSync(join(root, "acme"))
  writeFileSync(join(root, "acme", "products.csv"), sample("acme-products.csv"))
  writeFileSync(join(outside, "secret.csv"), "product_id\nX\n")
  symlinkSync(join(outside, "secret.csv"), join(root, "acme", "link.csv"))
  symlinkSync(outside, join(root, "escape"))
  writeFileSync(join(root, "bad.csv"), Buffer.from([0x61, 0xff, 0x0a]))

  it("reads a file inside the directory", async () => {
    expect(await readFeedFile(root, "acme/products.csv")).toContain("ACME-P1")
    const s = csvSupplier({}, { kind: "file", path: "acme/products.csv" })
    const page = await connectorFor(s, { env: { SUPPLIER_FEED_DIR: root } })
      .fetchProducts!(ctxFor(s))
    expect(page.items).toHaveLength(2)
  })

  it.each([
    ["../x.csv", "config_invalid"],
    ["/etc/passwd", "config_invalid"],
    ["acme/../../x", "config_invalid"],
    ["acme/link.csv", "config_invalid"],
    ["escape/secret.csv", "config_invalid"],
    ["acme", "config_invalid"],
    ["missing.csv", "unavailable"],
    ["bad.csv", "parse_error"],
  ])("refuses %s", async (p, code) => {
    expect(await codeOf(readFeedFile(root, p))).toBe(code)
  })

  it("needs the directory to be configured and to exist, and enforces the size limit", async () => {
    expect(await codeOf(readFeedFile(undefined, "a.csv"))).toBe(
      "config_invalid"
    )
    expect(await codeOf(readFeedFile(join(root, "nope"), "a.csv"))).toBe(
      "config_invalid"
    )
    expect(await codeOf(readFeedFile(root, "acme/products.csv", 10))).toBe(
      "too_large"
    )
  })
})

describe("json_feed", () => {
  it("reads the configured items path, generation time and nested variants", async () => {
    const s = jsonSupplier()
    const page = await connectorFor(s).fetchProducts!(
      ctxFor(s, { upload: sample("acme-products.json") })
    )
    expect(page.feed_generated_at).toBe("2026-11-27T12:00:00Z")
    expect(page.items).toHaveLength(2)
    const m = rawMapper.product(page.items[0], mapCtx(s))
    expect(m.ok && m.value).toMatchObject({
      external_product_id: "ACME-P1",
      brand: "Acme Test",
      images: ["https://img.example.test/acme/p1.jpg"],
      attributes: [
        { key: "Material", value: "Baumwolle", original: "Baumwolle" },
        { key: "Gewicht", value: "100 g", original: "100 g" },
      ],
      content: {
        "de-DE": { title: "Testprodukt 1" },
        "nl-NL": { title: "Testproduct 1" },
      },
    })
    expect(m.ok && m.value.provenance.identity).toMatchObject({
      source_path: "product_id",
      run_id: "ssrun_test",
      status: "valid",
    })
  })

  it.each([
    ["malformed", '{"products": [', "parse_error"],
    ["wrong shape", '{"products": {"a": 1}}', "invalid_response"],
    ["non-object item", '{"products": [1]}', "invalid_response"],
    ["too deep", "[".repeat(40) + "]".repeat(40), "parse_error"],
    ["empty", '{"products": []}', "empty_feed"],
  ])("rejects %s JSON", async (_n, text, code) => {
    const s = jsonSupplier()
    expect(
      await codeOf(connectorFor(s).fetchProducts!(ctxFor(s, { upload: text })))
    ).toBe(code)
  })

  it("treats an array document as the item list when no @items is mapped", async () => {
    const s = jsonSupplier()
    delete (s.mapping.fields as Record<string, string>)["@items"]
    const page = await connectorFor(s).fetchStock!(
      ctxFor(s, { upload: '[{"variant_id": "A"}]' })
    )
    expect(page.items).toHaveLength(1)
    expect(
      await connectorFor(s).validateConnection(ctxFor(s, { upload: "[]" }))
    ).toMatchObject({ ok: true })
  })

  it("rejects unknown reserved mapping keys", () => {
    const s = jsonSupplier()
    ;(s.mapping.fields as Record<string, string>)["@evil"] = "x"
    expect(() => connectorFor(s)).toThrow(
      expect.objectContaining({ code: "config_invalid" })
    )
    expect(() =>
      connectorFor({
        ...s,
        integration_type: "ftp" as any,
        mapping: jsonSupplier().mapping,
      })
    ).toThrow(ConnectorError)
  })
})

describe("record mapper quarantine and edge cases", () => {
  const s = jsonSupplier()
  const mapper = rawMapper
  const product = (data: Record<string, unknown>) =>
    mapper.product({ position: 7, data }, mapCtx(s))
  const codes = (r: ReturnType<typeof product>) =>
    r.ok ? [] : r.quarantine.errors.map((e) => e.code)

  it("quarantines missing and malformed identifiers with the feed position", () => {
    const r = product({ name_de: "x" })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.quarantine).toMatchObject({
      supplier_id: "acme-json",
      position: 7,
    })
    expect(codes(r)).toEqual(["missing_required"])
    expect(codes(product({ product_id: "bad id!" }))).toEqual([
      "invalid_identifier",
    ])
    expect(
      codes(product({ product_id: "P", variants: [{ variant_id: "../../x" }] }))
    ).toEqual(["invalid_identifier"])
    expect(codes(product({ product_id: "P", variants: [{}, {}] }))).toEqual([
      "missing_required",
    ])
  })

  it("quarantines non-scalars, bad quantities, missing currency and too many variants", () => {
    expect(codes(product({ product_id: "P", brand: { a: 1 } }))).toEqual([
      "schema_invalid",
    ])
    expect(
      codes(
        product({ product_id: "P", variants: [{ variant_id: "V", qty: "-1" }] })
      )
    ).toEqual(["invalid_quantity"])
    expect(
      codes(
        product({
          product_id: "P",
          variants: [{ variant_id: "V", qty: "1.5" }],
        })
      )
    ).toEqual(["invalid_quantity"])
    const multi = { ...s, currencies: ["EUR", "CHF"] }
    const r = mapper.product(
      {
        position: 1,
        data: {
          product_id: "P",
          variants: [{ variant_id: "V", net_price: "1,00" }],
        },
      },
      mapCtx(multi)
    )
    expect(r.ok ? [] : r.quarantine.errors.map((e) => e.code)).toEqual([
      "missing_required",
    ])
    const many = Array.from({ length: 101 }, (_, i) => ({
      variant_id: `V${i}`,
    }))
    expect(codes(product({ product_id: "P", variants: many }))).toEqual([
      "schema_invalid",
    ])
    expect(codes(product({ product_id: "P", variants: "nope" }))).toEqual([
      "schema_invalid",
    ])
    expect(
      codes(product({ product_id: "P", description_de: "only description" }))
    ).toEqual(["missing_required"])
    expect(codes(product({ product_id: "P", specs: "x" }))).toEqual([
      "schema_invalid",
    ])
    expect(
      codes(product({ product_id: "P", name_de: "x".repeat(20_001) }))
    ).toEqual(["too_long"])
  })

  it("never resolves prototype paths and keeps unmapped stock words unknown", () => {
    const evil = {
      ...s,
      mapping: {
        ...s.mapping,
        fields: { ...s.mapping.fields, brand: "__proto__.polluted" },
      },
    }
    const r = mapper.product(
      {
        position: 1,
        data: JSON.parse('{"product_id":"P","__proto__":{"polluted":"x"}}'),
      },
      mapCtx(evil)
    )
    expect(r.ok && r.value.brand).toBeUndefined()
    expect(({} as any).polluted).toBeUndefined()
    const w = product({
      product_id: "P",
      variants: [
        { variant_id: "V", availability: "vielleicht" },
        { variant_id: "W", availability: "IN_STOCK" },
        { variant_id: "X", availability: "AUF LAGER" },
      ],
    })
    expect(w.ok && w.value.variants.map((v) => v.stock_state)).toEqual([
      "unknown",
      "in_stock",
      "in_stock",
    ])
    expect(w.ok && w.warnings).toContain("unmapped_stock_state")
  })

  it("maps attribute lists, image strings, shipping fields and a single-variant record", () => {
    const flat = {
      ...s,
      mapping: {
        ...s.mapping,
        fields: {
          external_product_id: "id",
          title: "name",
          images: "pics",
          "@list_separator": ";",
          attributes: "attrs",
          "attr.Farbe": "colour",
          weight_g: "w",
          lead_time_days: "lead",
          origin_country: "origin",
          source_sequence: "seq",
          cost: "price",
          rrp: "uvp",
        },
      },
    }
    const r = mapper.product(
      {
        position: 1,
        data: {
          id: "P9",
          name: "Titel",
          pics: "https://a/1.jpg; https://a/2.jpg",
          attrs: [{ name: "Größe", value: "M" }, { bad: 1 }],
          colour: "rot",
          w: "250",
          lead: "3",
          origin: "DE",
          seq: 12,
          price: 9.5,
          uvp: "19,99",
        },
      },
      mapCtx(flat)
    )
    expect(r.ok && r.value).toMatchObject({
      images: ["https://a/1.jpg", "https://a/2.jpg"],
      attributes: [
        { key: "Größe", value: "M" },
        { key: "Farbe", value: "rot" },
      ],
      shipping: { weight_g: 250, lead_time_days: 3, origin_country: "DE" },
      source_sequence: "12",
      variants: [
        {
          external_variant_id: "P9",
          cost: { currency: "EUR", amount_minor: "9.5" },
          rrp: { amount_minor: "19,99" },
          stock_state: "unknown",
        },
      ],
    })
    expect(
      codes(
        mapper.product(
          { position: 1, data: { id: "P", w: "1kg" } },
          mapCtx(flat)
        )
      )
    ).toEqual(["schema_invalid"])
  })

  it("maps cost and stock observations and quarantines missing cost", () => {
    const sp = acmeStockPriceSupplier("https://unused.example.test")
    const c = mapper.cost(
      {
        position: 1,
        data: {
          variant_id: "V1",
          net_price: "12,50",
          currency: "EUR",
          updated_at: "2026-11-20T08:00:00Z",
        },
      },
      mapCtx(sp)
    )
    expect(c.ok && c.value).toMatchObject({
      external_variant_id: "V1",
      cost: { currency: "EUR", amount_minor: "12,50" },
      cost_includes_vat: false,
    })
    const missing = mapper.cost(
      { position: 2, data: { variant_id: "V1" } },
      mapCtx(sp)
    )
    expect(!missing.ok && missing.quarantine).toMatchObject({
      external_record_id: "V1",
      errors: [{ code: "missing_required" }],
    })
    const st = mapper.stock(
      { position: 3, data: { variant_id: "V1", qty: "x" } },
      mapCtx(sp)
    )
    expect(!st.ok && st.quarantine.errors[0].code).toBe("invalid_quantity")
    const seq = {
      ...sp,
      mapping: {
        ...sp.mapping,
        fields: { ...sp.mapping.fields, source_sequence: "seq" },
      },
    }
    const ok = mapper.stock(
      { position: 4, data: { variant_id: "V1", seq: "5" } },
      mapCtx(seq)
    )
    expect(ok.ok && ok.value).toMatchObject({
      stock_state: "unknown",
      source_sequence: "5",
    })
    const cs = mapper.cost(
      { position: 5, data: { variant_id: "V1", net_price: "1", seq: "6" } },
      mapCtx(seq)
    )
    expect(cs.ok && cs.value.source_sequence).toBe("6")
  })

  it("passes results through hooks (AG-004-04 seam) without the RAW warning", () => {
    const hooked = createRecordMapper({
      product: (p) => ({ ok: true, value: { ...p, brand: "N" }, warnings: [] }),
      stock: (o) => ({ ok: true, value: o, warnings: [] }),
      cost: (o) => ({
        ok: false,
        quarantine: {
          supplier_id: o.supplier_id,
          errors: [{ code: "invalid_amount", path: "cost", message: "x" }],
        },
      }),
    })
    const p = hooked.product(
      { position: 1, data: { product_id: "P" } },
      mapCtx(s)
    )
    expect(p.ok && p.value.brand).toBe("N")
    expect(p.ok && p.warnings).toEqual([])
    const sp = acmeStockPriceSupplier("https://u.example.test")
    expect(
      hooked.stock({ position: 1, data: { variant_id: "V" } }, mapCtx(sp)).ok
    ).toBe(true)
    expect(
      hooked.cost(
        { position: 1, data: { variant_id: "V", net_price: "1" } },
        mapCtx(sp)
      ).ok
    ).toBe(false)
  })
})

describe("rest_api against the controlled supplier server", () => {
  const server = new SupplierTestServer()
  let base: string
  beforeAll(async () => {
    base = await server.start()
  })
  afterAll(() => server.stop())
  beforeEach(() => {
    server.reset()
    server.requireHeader = { name: "X-Api-Key", value: "zqx7" }
  })

  /** A context whose HTTP client never sleeps (retries run instantly). */
  function restCtx(
    supplier: SupplierConfig,
    env: Record<string, string> = TEST_ENV
  ): ConnectorContext {
    const ctx = createConnectorContext({
      supplier,
      run_id: "ssrun_rest",
      logger: quiet,
      env,
      now: () => new Date("2026-11-28T10:00:00Z"),
    })
    return {
      ...ctx,
      http: createSafeHttpClient({
        supplierId: `r-${Math.random()}`,
        rateLimit: supplier.rate_limit,
        env,
        sleep: async () => {},
        random: () => 0,
      }),
    }
  }
  const withRest = (
    over: Partial<NonNullable<SupplierConfig["mapping"]["rest"]>>,
    s = acmeTestSupplier(base)
  ) => ({
    ...s,
    mapping: { ...s.mapping, rest: { ...s.mapping.rest!, ...over } },
  })

  async function drain(
    s: SupplierConfig,
    kind: "fetchProducts" | "fetchStock" | "fetchPrices" = "fetchProducts"
  ) {
    const c = connectorFor(s) as any
    const ctx = restCtx(s)
    const ids: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = await c[kind](ctx, cursor)
      pages++
      ids.push(
        ...page.items.map((r: any) => r.data.product_id ?? r.data.variant_id)
      )
      cursor = page.next_cursor
      expect(page.checkpoint.run_id).toBe("ssrun_rest")
      if (cursor) expect(page.checkpoint.cursor).toBe(cursor)
    } while (cursor && pages < 50)
    return { ids, pages }
  }

  const ALL = ["ACME-P1", "ACME-P2", "ACME-P3", "ACME-P4", "ACME-P5"]

  it.each([
    ["page", { type: "page", param: "page", size_param: "limit", size: 2 }],
    ["page without size", { type: "page", param: "page" }],
    [
      "offset",
      { type: "offset", param: "offset", size_param: "limit", size: 2 },
    ],
    [
      "cursor",
      { type: "cursor", param: "cursor", cursor_path: "meta.next_cursor" },
    ],
    ["link", { type: "link", next_path: "meta.next" }],
  ])("paginates with %s", async (_n, pagination) => {
    const { ids } = await drain(withRest({ pagination: pagination as any }))
    expect(ids).toEqual(ALL)
    expect(server.requests.every((r) => r.authPresent)).toBe(true)
  })

  it("fetches everything with pagination none in one request", async () => {
    server.pageSize = 100
    const { ids, pages } = await drain(
      withRest({ pagination: { type: "none" } })
    )
    expect(ids).toEqual(ALL)
    expect(pages).toBe(1)
  })

  it("fetches stock and price endpoints and maps them", async () => {
    const s = acmeStockPriceSupplier(base)
    const stock = await drain(s, "fetchStock")
    expect(stock.ids).toHaveLength(10)
    const prices = await drain(s, "fetchPrices")
    expect(prices.ids).toHaveLength(10)
    const page = await (connectorFor(s) as any).fetchStock(restCtx(s))
    const obs = rawMapper.stock(page.items[0], mapCtx(s))
    expect(obs.ok && obs.value).toMatchObject({
      external_variant_id: "ACME-P1-S",
      stock_state: "in_stock",
      quantity: 10,
    })
  })

  it("stops runaway pagination at max_pages and max_items", async () => {
    expect(await codeOf(drain(withRest({ max_pages: 2 })))).toBe(
      "pagination_limit"
    )
    expect(await codeOf(drain(withRest({ max_items: 3 })))).toBe(
      "pagination_limit"
    )
  })

  it("incremental updates move the checkpoint to the run start on the last page", async () => {
    const s = acmeTestSupplier(base)
    const c = connectorFor(s)
    const ctx = restCtx(s)
    const first = await c.fetchProductUpdates!(ctx, {
      since: "2026-11-20T08:03:00.000Z",
      run_id: "ssrun_rest",
    })
    expect(first.items.map((r) => r.data.product_id)).toEqual([
      "ACME-P3",
      "ACME-P4",
    ])
    expect(first.checkpoint).toMatchObject({
      since: "2026-11-20T08:03:00.000Z",
      cursor: first.next_cursor,
    })
    const second = await c.fetchProductUpdates!(ctx, first.checkpoint!)
    expect(second.items.map((r) => r.data.product_id)).toEqual(["ACME-P5"])
    expect(second.next_cursor).toBeUndefined()
    expect(second.checkpoint).toEqual({
      since: "2026-11-28T10:00:00.000Z",
      run_id: "ssrun_rest",
    })
    expect(
      server.requests.every(
        (r) => r.query.changed_since === "2026-11-20T08:03:00.000Z"
      )
    ).toBe(true)
    expect(await codeOf(c.fetchProductUpdates!(ctx, { run_id: "x" }))).toBe(
      "config_invalid"
    )
    server.products = []
    const none = await c.fetchProductUpdates!(ctx, {
      since: "2026-11-27T00:00:00Z",
      run_id: "r",
    })
    expect(none.items).toEqual([])
  })

  it.each([
    ["unauthorized", "auth_failed"],
    ["rate_limited", "rate_limited"],
    ["server_error", "unavailable"],
    ["malformed_json", "invalid_response"],
    ["wrong_shape", "invalid_response"],
    ["wrong_content_type", "invalid_response"],
    ["empty", "empty_feed"],
    ["redirect_other_host", "redirect_blocked"],
    ["deep_json", "invalid_response"],
  ])("maps server mode %s to %s", async (mode, code) => {
    server.mode = mode as any
    const s = acmeTestSupplier(base)
    expect(await codeOf(connectorFor(s).fetchProducts!(restCtx(s)))).toBe(code)
  })

  it("a partial feed fails on the page that breaks and keeps the earlier page's cursor", async () => {
    server.mode = "partial"
    const s = acmeTestSupplier(base)
    const c = connectorFor(s)
    const ctx = restCtx(s)
    const p1 = await c.fetchProducts!(ctx)
    expect(p1.items).toHaveLength(2)
    expect(await codeOf(c.fetchProducts!(ctx, p1.next_cursor))).toBe(
      "unavailable"
    )
    server.mode = "ok"
    const resumed = await c.fetchProducts!(ctx, p1.checkpoint!.cursor)
    expect(resumed.items.map((r) => r.data.product_id)).toEqual([
      "ACME-P3",
      "ACME-P4",
    ])
  })

  it("fails with auth_secret_missing before any request when the secret is not set", async () => {
    const s = acmeTestSupplier(base)
    const env = { NODE_ENV: "test", SUPPLIER_TEST_ALLOW_LOCALHOST: "1" }
    expect(await codeOf(connectorFor(s).fetchProducts!(restCtx(s, env)))).toBe(
      "auth_secret_missing"
    )
    expect(server.requests).toHaveLength(0)
  })

  it("sends bearer and basic auth", async () => {
    server.requireHeader = undefined
    const env = {
      ...TEST_ENV,
      SUPPLIER_ACME_TEST__U: "user",
      SUPPLIER_ACME_TEST__P: "pass",
    }
    for (const auth of [
      { method: "bearer", secret_ref: "SUPPLIER_ACME_TEST__P" },
      {
        method: "basic",
        username_ref: "SUPPLIER_ACME_TEST__U",
        secret_ref: "SUPPLIER_ACME_TEST__P",
      },
    ] as const) {
      const s = { ...acmeTestSupplier(base), auth }
      await connectorFor(s).fetchProducts!(restCtx(s, env))
    }
    expect(server.requests.filter((r) => r.authPresent)).toHaveLength(2)
  })

  it("refuses hosts outside the allow-list outside test mode", async () => {
    const s = withRest({ base_url: "https://api.not-allowed.example.test" })
    expect(
      await codeOf(
        connectorFor(s).fetchProducts!(
          restCtx(s, { SUPPLIER_ACME_TEST__API_KEY: "k" })
        )
      )
    ).toBe("host_not_allowed")
    const local = acmeTestSupplier(base)
    expect(
      await codeOf(
        connectorFor(local).fetchProducts!(
          restCtx(local, { SUPPLIER_ACME_TEST__API_KEY: "k" })
        )
      )
    ).toBe("host_not_allowed")
  })

  it("validates the connection and reports capability gaps", async () => {
    const s = acmeTestSupplier(base)
    expect(await connectorFor(s).validateConnection(restCtx(s))).toMatchObject({
      ok: true,
    })
    server.mode = "unauthorized"
    expect(await connectorFor(s).validateConnection(restCtx(s))).toMatchObject({
      ok: false,
      code: "auth_failed",
    })
    const noStock = withRest({ stock_path: undefined })
    const check = await connectorFor(noStock).validateConnection(
      restCtx(noStock)
    )
    expect(check).toMatchObject({ ok: false, code: "capability_missing" })
    expect(check.capabilities.stock).toBe(false)
    expect(hasStockSource(connectorFor(noStock))).toBe(false)
  })

  it("rejects tampered cursors and validates its own", () => {
    expect(decodeCursor(encodeCursor({ v: "2", p: 1, n: 2 }))).toEqual({
      v: "2",
      p: 1,
      n: 2,
      s: undefined,
      t: undefined,
    })
    for (const bad of [
      "!!",
      Buffer.from('{"v":1}').toString("base64url"),
      Buffer.from("[").toString("base64url"),
      "a".repeat(5000),
    ]) {
      expect(() => decodeCursor(bad)).toThrow(
        expect.objectContaining({ code: "config_invalid" })
      )
    }
  })

  it("link pagination refuses a next link to another host", async () => {
    const s = withRest({ pagination: { type: "link", next_path: "meta.next" } })
    const c = connectorFor(s)
    const evil = encodeCursor({
      v: "https://evil.example.test/v1/products?page=2",
      p: 1,
      n: 2,
    })
    expect(await codeOf(c.fetchProducts!(restCtx(s), evil))).toBe(
      "host_not_allowed"
    )
  })

  it("never puts the secret into errors or check messages", async () => {
    server.mode = "unauthorized"
    const s = acmeTestSupplier(base)
    const check = await connectorFor(s).validateConnection(restCtx(s))
    const e = await connectorFor(s).fetchProducts!(restCtx(s)).catch((x) => x)
    expect(
      JSON.stringify(check) + String(e.message) + String(e.stack)
    ).not.toContain("zqx7")
  })
})
