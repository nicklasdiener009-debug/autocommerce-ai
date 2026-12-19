import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  ConnectorError,
  type ConnectorContext,
  type SafeLogger,
  type SupplierConfig,
} from "../../contract"
import {
  connectorFor,
  createConnectorContext,
  createNormalisingHooks,
  createRecordMapper,
  parseXml,
} from ".."
import { expectContentType } from "../../http"
import { genericFeedSupplier } from "../examples/generic-feed"
import { createCostSync } from "../../sync/cost"
import {
  FakeLinks,
  FakeOwners,
  MemoryStore,
  SUP,
  suppliers,
} from "../../sync/__tests__/fakes"

/**
 * B148-02 generic supplier feed adapter: one mapping config per format, the
 * same synthetic data as CSV and as XML gives the same validated canonical
 * records; the XML reader refuses unsafe or malformed documents.
 */

const SAMPLES = join(__dirname, "../../../../scripts/supplier-samples")
const sample = (f: string) => readFileSync(join(SAMPLES, f), "utf8")
const quiet: SafeLogger = { info() {}, warn() {} }
const mapper = createRecordMapper(
  createNormalisingHooks({ imageHosts: ["img.example.test"] })
)

function ctxFor(s: SupplierConfig, upload: string): ConnectorContext {
  return {
    ...createConnectorContext({
      supplier: s,
      run_id: "ssrun_generic",
      logger: quiet,
      env: { NODE_ENV: "test" },
      now: () => new Date("2026-12-13T05:10:00Z"),
    }),
    upload,
  }
}
const mapCtx = (supplier: SupplierConfig) => ({
  supplier,
  run_id: "ssrun_generic",
  observed_at: "2026-12-13T05:10:00.000Z",
})

async function codeOf(p: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof p === "function" ? p() : p)
    return "ok"
  } catch (e) {
    if (e instanceof ConnectorError) return e.code
    throw e
  }
}

async function readAll(kind: "csv_feed" | "xml_feed", text: string) {
  const s = genericFeedSupplier(kind)
  const c = connectorFor(s)
  const ctx = ctxFor(s, text)
  const products = (await c.fetchProducts!(ctx)).items.map((r) =>
    mapper.product(r, mapCtx(s))
  )
  const stock = (await c.fetchStock!(ctx)).items.map((r) =>
    mapper.stock(r, mapCtx(s))
  )
  const cost = (await c.fetchPrices!(ctx)).items.map((r) =>
    mapper.cost(r, mapCtx(s))
  )
  return { products, stock, cost }
}

/** The business fields an operator checks, per format. */
function view(out: Awaited<ReturnType<typeof readAll>>) {
  return {
    products: out.products.map((m) =>
      m.ok
        ? m.value.variants.map((v: any) => ({
            sku: v.sku,
            gtin: v.gtin ?? null,
            title: m.value.content["de-DE"]?.title,
            rrp: v.rrp ?? null,
            cost: v.cost ?? null,
            images: m.value.images,
            stock: [v.stock_state, v.quantity],
          }))
        : { quarantined: m.quarantine.errors.map((e: any) => e.code) }
    ),
    stock: out.stock.map((m) =>
      m.ok
        ? {
            id: m.value.external_variant_id,
            q: m.value.quantity,
            s: m.value.stock_state,
          }
        : { quarantined: m.quarantine.errors.map((e: any) => e.code) }
    ),
    cost: out.cost.map((m) =>
      m.ok
        ? {
            id: m.value.external_variant_id,
            cost: m.value.cost,
            rrp: m.value.rrp,
          }
        : { quarantined: m.quarantine.errors.map((e: any) => e.code) }
    ),
  }
}

describe("generic feed adapter (B148-02)", () => {
  it("CSV and XML with one mapping each give the same validated records", async () => {
    const csv = view(await readAll("csv_feed", sample("generic-feed.csv")))
    const xml = view(await readAll("xml_feed", sample("generic-feed.xml")))
    expect(xml).toEqual(csv)
    expect(csv.products[0]).toEqual([
      {
        sku: "GEN-001",
        gtin: "4006381333931",
        title: "Testlamp wit",
        rrp: { currency: "EUR", amount_minor: "2495" },
        cost: { currency: "EUR", amount_minor: "940" },
        images: ["https://img.example.test/gen/001.jpg"],
        stock: ["in_stock", 12],
      },
    ])
    // an empty ean is absent, never invented; & survives CDATA and CSV alike
    expect(csv.products[1]).toEqual([
      expect.objectContaining({
        gtin: null,
        title: "Testkussen & plaid",
        stock: ["out_of_stock", 0],
      }),
    ])
    expect(csv.stock).toEqual([
      { id: "GEN-001", q: 12, s: "in_stock" },
      { id: "GEN-002", q: 0, s: "out_of_stock" },
      { id: "GEN-003", q: 250, s: "in_stock" },
    ])
    expect(csv.cost[2]).toEqual({
      id: "GEN-003",
      cost: { currency: "EUR", amount_minor: "205" },
      rrp: { currency: "EUR", amount_minor: "749" },
    })
  })

  it("validates each record: a bad price, ean or stock is quarantined, the rest pass", async () => {
    const bad = [
      "sku,title,price,cost,currency,stock,image,ean,updated_at",
      'GEN-1,Ok,"1,00","0,50",EUR,1,https://img.example.test/a.jpg,,2026-12-13T05:00:00Z',
      'GEN-2,Bad cost,"1,00",abc,EUR,1,https://img.example.test/a.jpg,,2026-12-13T05:00:00Z',
      'GEN-3,Bad stock,"1,00","0,50",EUR,-4,https://img.example.test/a.jpg,,2026-12-13T05:00:00Z',
      'GEN-4,Bad ean,"1,00","0,50",EUR,1,https://img.example.test/a.jpg,123,2026-12-13T05:00:00Z',
      'GEN-5,Foreign image,"1,00","0,50",EUR,1,https://evil.example.test/a.jpg,,2026-12-13T05:00:00Z',
    ].join("\n")
    const out = await readAll("csv_feed", bad)
    // a bad ean is dropped with a warning (identity kept by sku); a bad
    // cost, a negative stock or an image off the allow-list quarantines
    expect(out.products.map((m) => m.ok)).toEqual([
      true,
      false,
      false,
      true,
      false,
    ])
    const g4 = out.products[3] as any
    expect(g4.value.variants[0].gtin).toBeUndefined()
    expect(g4.warnings.join(" ")).toContain("gtin_invalid")
    expect(out.cost.map((m) => m.ok)).toEqual([true, false, true, true, true])
    expect(out.stock.map((m) => m.ok)).toEqual([true, true, false, true, true])
  })

  it("an XML feed with one item is a list of one; an empty catalog is an empty feed", async () => {
    const one =
      '<catalog><product ean=""><sku>ONE</sku><title>T</title><cost currency="EUR">1,00</cost><stock>3</stock></product></catalog>'
    const out = await readAll("xml_feed", one)
    expect(out.stock.map((m) => m.ok && m.value.quantity)).toEqual([3])
    // like CSV: an empty feed is refused unless empty_feed_valid is set
    const s = genericFeedSupplier("xml_feed")
    expect(
      await codeOf(connectorFor(s).fetchStock!(ctxFor(s, "<catalog/>")))
    ).toBe("empty_feed")
  })

  it("an XML feed whose items path is wrong or not a list fails as a whole", async () => {
    const s = genericFeedSupplier("xml_feed")
    const run = (x: SupplierConfig, xml: string) =>
      codeOf(connectorFor(x).fetchProducts!(ctxFor(x, xml)))
    expect(await run(s, "<catalog><item><sku>A</sku></item></catalog>")).toBe(
      "empty_feed"
    )
    const noPath = { ...s, mapping: { ...s.mapping, fields: { sku: "sku" } } }
    expect(await run(noPath, "<a/>")).toBe("config_invalid")
    expect(
      await run(
        s,
        "<catalog><product>x</product><product>y</product></catalog>"
      )
    ).toBe("invalid_response")
    expect(await run(s, "<catalog><product>")).toBe("parse_error")
  })
})

describe("hold rules on a generic feed (B148-02)", () => {
  // The price-spike hold is the cost sync's own rule (sync/cost.ts, above
  // price_alert_threshold_bp the change waits for an operator); the
  // stock_mass_zero hold is B130-08's run guard in sync. Both act on the
  // canonical observations, so they apply to every connector type.
  it("a cost spike in an XML feed is held for review, the old cost stays", async () => {
    const s = genericFeedSupplier("xml_feed", { id: SUP })
    const feed = (cost: string, at: string) =>
      `<catalog><product ean=""><sku>GEN-003</sku><title>T</title><cost currency="EUR">${cost}</cost><stock>5</stock><updated_at>${at}</updated_at></product></catalog>`
    const costs = async (xml: string) =>
      (await connectorFor(s).fetchPrices!(ctxFor(s, xml))).items.map((r) => {
        const m = mapper.cost(r, mapCtx(s))
        if (!m.ok) throw new Error("quarantined")
        return m.value
      })
    const store = new MemoryStore()
    const sync = createCostSync({
      owners: new FakeOwners(),
      store,
      links: new FakeLinks().add("GEN-003"),
      suppliers: suppliers({
        id: SUP,
        currencies: ["EUR"],
        capabilities: {
          stock_full_snapshot: false,
          prices_full_snapshot: false,
        },
        mapping: {
          ordering: "source_timestamp",
          price_alert_threshold_bp: 2000,
        },
      } as any),
      now: () => new Date("2026-12-13T08:00:00Z"),
    })
    const run = async (xml: string, run_id: string) =>
      sync.applyCosts(SUP, await costs(xml), {
        run_id,
        complete_snapshot: false,
      } as any)
    const first = await run(feed("2,05", "2026-12-13T05:00:00Z"), "ssrun_1")
    expect(first[0]).toMatchObject({ outcome: "applied", code: "first_cost" })
    const spike = await run(feed("4,10", "2026-12-13T06:00:00Z"), "ssrun_2")
    expect(spike[0]).toMatchObject({
      outcome: "pending_review",
      code: "over_threshold",
    })
    const [offer] = await store.listOffers(SUP, ["GEN-003"])
    expect(offer.cost_amount_minor).toBe("205")
    // within the threshold (+10 %) it applies
    expect(
      (await run(feed("2,25", "2026-12-13T07:00:00Z"), "ssrun_3"))[0].outcome
    ).not.toBe("rejected")
  })
})

describe("safe XML reader (B148-02)", () => {
  const refused = [
    [
      "XXE",
      '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><r>&x;</r>',
    ],
    [
      "billion laughs",
      '<!DOCTYPE l [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><l>&b;</l>',
    ],
    ["unknown entity", "<r>&nbsp;</r>"],
    ["bare ampersand", "<r>a & b</r>"],
    ["bad char ref", "<r>&#0;</r>"],
    ["surrogate ref", "<r>&#xD800;</r>"],
    ["mismatched", "<a><b></a></b>"],
    ["unclosed", "<a><b>"],
    ["two roots", "<a/><b/>"],
    ["text outside", "x<a/>"],
    ["unquoted attr", "<a x=1/>"],
    ["duplicate attr", '<a x="1" x="2"/>'],
    ["< in attr", '<a x="<"/>'],
    ["empty", ""],
    ["too deep", "<a>".repeat(40) + "</a>".repeat(40)],
  ] as const
  it.each(refused)("refuses %s with parse_error", async (_n, xml) => {
    expect(await codeOf(() => parseXml(xml))).toBe("parse_error")
  })

  it("reads attributes, repeats, CDATA, comments, entities and namespaces", () => {
    const doc = parseXml(
      '\ufeff<?xml version="1.0"?><!-- c --><f:feed xmlns:f="urn:x" n="1"><i a="&lt;1&gt;">A &amp; B&#33;&#x21;</i><i><![CDATA[<raw> & ]]></i><e/><t>  x  </t></f:feed>'
    ) as any
    const f = doc["f:feed"]
    expect(f["@n"]).toBe("1")
    expect(f.i).toEqual([{ "@a": "<1>", "#text": "A & B!!" }, "<raw> &"])
    expect(f.e).toBe("")
    expect(f.t).toBe("x")
  })

  it("never creates prototype keys", () => {
    const doc = parseXml(
      '<r __proto__="x"><__proto__><polluted>1</polluted></__proto__><constructor>2</constructor><ok>3</ok></r>'
    ) as any
    expect(Object.keys(doc.r)).toEqual(["ok"])
    expect(({} as any).polluted).toBeUndefined()
  })

  it("https feeds must declare an XML content type", () => {
    const res = (t: string) =>
      ({ status: 200, headers: { "content-type": t }, body: "" }) as any
    expect(() => expectContentType(res("application/xml"), "xml")).not.toThrow()
    expect(() =>
      expectContentType(res("text/xml; charset=utf-8"), "xml")
    ).not.toThrow()
    expect(() =>
      expectContentType(res("application/rss+xml"), "xml")
    ).not.toThrow()
    expect(() => expectContentType(res("text/html"), "xml")).toThrow()
    expect(() => expectContentType(res("application/json"), "xml")).toThrow()
  })
})
