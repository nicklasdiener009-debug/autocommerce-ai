import type { CanonicalProduct } from "../../contract"
import { CHUNK, quarantineCode, SupplierCatalogueSync } from ".."

const mockRunImport = jest.fn()
jest.mock("../../../../modules/catalogue-import/lib/run", () => ({
  runImport: (...a: unknown[]) => mockRunImport(...a),
}))

/**
 * The catalogue domain end to end with a fake container: real validation,
 * identity and feed mapping; the importer and the link module are fakes
 * that record what they were given (supplier-pipeline.md section 7.2).
 */

const T = "2026-12-01T10:00:00Z"
const ENV = {
  CATALOGUE_IMAGE_HOSTS: "img.example.test, BAD HOST,cdn.example.test",
}
const OPTS = { run_id: "ssrun_1", apply: true, confirm_updates: false }

function product(
  id: string,
  over: Partial<CanonicalProduct> = {}
): CanonicalProduct {
  return {
    supplier_id: "acme-test",
    external_product_id: id,
    brand: "Acme",
    content: { "de-DE": { title: `Tasse ${id}` } },
    attributes: [],
    images: ["https://img.example.test/a.jpg"],
    variants: [
      {
        external_variant_id: `${id}-S`,
        sku: `ACME-${id}-S`,
        gtin: "4006381333931",
        mpn: `MUG-${id}`,
        options: { Größe: "S" },
        attributes: [],
        cost: { currency: "EUR", amount_minor: "450" },
        stock_state: "in_stock",
        quantity: 3,
      },
    ],
    observed_at: T,
    run_id: "ssrun_1",
    provenance: {},
    source_updated_at: "2026-11-30T08:00:00Z",
    ...over,
  }
}

type Rec = {
  external_id: string
  action: string
  result: string
  product_id?: string
  errors: { code: string; path: string; message: string }[]
}
const rec = (id: string, over: Partial<Rec> = {}): Rec => ({
  external_id: id,
  action: "create",
  result: "applied",
  product_id: `prod_${id}`,
  errors: [],
  ...over,
})
const report = (records: Rec[], over: Record<string, unknown> = {}) => ({
  id: `cirun_${mockRunImport.mock.calls.length}`,
  status: "completed",
  fatal: null,
  counts: { create: records.length, applied: records.length },
  records,
  ...over,
})

function setup(
  opts: {
    stored?: Record<string, any>
    owners?: Record<string, string>
    variants?: any[]
  } = {}
) {
  const writes: any[][] = []
  const links = {
    findProductLinks: jest.fn(async (_s: string, ids: string[]) => {
      const m = new Map<string, any>()
      for (const id of ids) if (opts.stored?.[id]) m.set(id, opts.stored[id])
      return m
    }),
    findVariantOwners: jest.fn(
      async () => new Map(Object.entries(opts.owners ?? {}))
    ),
    saveLinks: jest.fn(async (w: any[]) => {
      writes.push(w)
      return {
        ids: new Map(
          w.map((x) => [
            x.external_product_id,
            `splink_${x.external_product_id}`,
          ])
        ),
        created: w.length,
        updated: 0,
      }
    }),
    proposeMatchCandidates: jest.fn(async (ids: string[]) => ids.length),
  }
  const graph = jest.fn(async () => ({ data: opts.variants ?? [] }))
  const registry: Record<string, unknown> = {
    supplier_catalogue: links,
    query: { graph },
  }
  const container = { resolve: (k: string) => registry[k] } as any
  const sync = new SupplierCatalogueSync(container, {
    env: ENV,
    now: () => new Date("2026-12-02T00:00:00Z"),
    rules: async (id) => (id === "acme-test" ? { currencies: ["EUR"] } : null),
  })
  return { sync, links, graph, writes }
}

beforeEach(() => mockRunImport.mockReset())

describe("quarantineCode", () => {
  it("maps importer codes to contract codes and defaults to schema_invalid", () => {
    expect(quarantineCode("missing_field")).toBe("missing_required")
    expect(quarantineCode("invalid_sku")).toBe("invalid_identifier")
    expect(quarantineCode("invalid_price")).toBe("invalid_amount")
    expect(quarantineCode("duplicate_handle")).toBe("duplicate_external_id")
    expect(quarantineCode("invalid_image")).toBe("image_not_allowed")
    expect(quarantineCode("something_new")).toBe("schema_invalid")
    expect(quarantineCode("constructor")).toBe("schema_invalid")
  })
})

describe("applyProducts", () => {
  it("imports, links variants to Medusa variants and proposes matches", async () => {
    const { sync, links, writes } = setup({
      variants: [
        {
          id: "variant_S1",
          product_id: "prod_P1",
          metadata: { ac_external_id: "P1-S" },
        },
        { id: "variant_x", product_id: "prod_P1", metadata: null },
      ],
    })
    mockRunImport.mockResolvedValueOnce(report([rec("P1")]))
    const out = await sync.applyProducts("acme-test", [product("P1")], OPTS)

    const [, input, env] = mockRunImport.mock.calls[0]
    expect(input).toMatchObject({
      format: "json",
      apply: true,
      confirm_updates: false,
      profile: "supplier",
      sync_run_id: "ssrun_1",
    })
    expect(JSON.parse(input.content).products).toHaveLength(1)
    expect(env).toBe(ENV)

    expect(writes).toHaveLength(1)
    expect(writes[0][0]).toMatchObject({
      supplier_id: "acme-test",
      external_product_id: "P1",
      product_id: "prod_P1",
      last_run_id: "ssrun_1",
      last_result: "applied",
      quarantine: null,
      source_updated_at: new Date("2026-11-30T08:00:00Z"),
      seen_at: new Date("2026-12-02T00:00:00Z"),
      variants: [
        {
          external_variant_id: "P1-S",
          variant_id: "variant_S1",
          sku: "ACME-P1-S",
          gtin: "4006381333931",
          gtin14: "04006381333931",
        },
      ],
      content: {
        catalogue_import_run_id: out.catalogue_import_run_id,
        provenance: { run_id: "ssrun_1" },
      },
    })
    expect(writes[0][0].content.content_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(writes[0][0].variants[0].brand_mpn).toBeTruthy()
    expect(links.proposeMatchCandidates).toHaveBeenCalledWith(["splink_P1"])
    expect(out).toMatchObject({
      status: "completed",
      catalogue_import_run_ids: [out.catalogue_import_run_id],
      results: [
        {
          external_product_id: "P1",
          result: "applied",
          product_id: "prod_P1",
          link_id: "splink_P1",
        },
      ],
      quarantine: [],
    })
    expect(out.counts).toMatchObject({
      received: 1,
      quarantined: 0,
      valid: 1,
      links_created: 1,
      links_updated: 0,
      match_candidates_created: 1,
      applied: 1,
    })
  })

  it("writes nothing on a preview and reports what would happen", async () => {
    const { sync, links, graph } = setup()
    mockRunImport.mockResolvedValueOnce(
      report([rec("P1", { result: "would_apply", product_id: undefined })])
    )
    const out = await sync.applyProducts("acme-test", [product("P1")], {
      ...OPTS,
      apply: false,
    })
    expect(links.saveLinks).not.toHaveBeenCalled()
    expect(links.proposeMatchCandidates).not.toHaveBeenCalled()
    expect(graph).not.toHaveBeenCalled()
    expect(out.results).toEqual([
      { external_product_id: "P1", result: "would_apply" },
    ])
    expect(out.counts.match_candidates_created).toBe(0)
    expect(out.counts.links_created).toBe(0)
  })

  it("quarantines a variant that already belongs to another product", async () => {
    const { sync } = setup({ owners: { "P1-S": "OTHER" } })
    mockRunImport.mockResolvedValueOnce(report([]))
    const out = await sync.applyProducts("acme-test", [product("P1")], OPTS)
    expect(out.quarantine).toEqual([
      {
        supplier_id: "acme-test",
        external_record_id: "P1",
        position: 1,
        errors: [
          expect.objectContaining({
            code: "duplicate_external_id",
            path: "variants.external_variant_id",
          }),
        ],
      },
    ])
    expect(out.results).toEqual([
      { external_product_id: "P1", result: "quarantined" },
    ])
    expect(out.counts).toMatchObject({ quarantined: 1, valid: 0 })
    const [, input] = mockRunImport.mock.calls[0]
    expect(JSON.parse(input.content).products).toEqual([])
  })

  it("quarantines a product that fails the supplier's rules", async () => {
    const { sync } = setup()
    mockRunImport.mockResolvedValueOnce(report([rec("P2")]))
    const bad = product("P1", {
      variants: [
        {
          ...product("P1").variants[0],
          cost: { currency: "USD", amount_minor: "450" },
        },
      ],
    })
    const out = await sync.applyProducts(
      "acme-test",
      [bad, product("P2")],
      OPTS
    )
    expect(out.quarantine.map((q) => q.external_record_id)).toEqual(["P1"])
    expect(out.counts).toMatchObject({ received: 2, quarantined: 1, valid: 1 })
    expect(
      out.results.find((r) => r.external_product_id === "P1")?.result
    ).toBe("quarantined")
  })

  it("holds a changed GTIN back until updates are confirmed", async () => {
    const stored = {
      P1: {
        external_product_id: "P1",
        product_id: "prod_P1",
        variants: [{ external_variant_id: "P1-S", gtin: "4006381333948" }],
      },
    }
    const held = setup({ stored })
    mockRunImport.mockResolvedValueOnce(report([]))
    const out = await held.sync.applyProducts(
      "acme-test",
      [product("P1")],
      OPTS
    )
    expect(JSON.parse(mockRunImport.mock.calls[0][1].content).products).toEqual(
      []
    )
    expect(out.results).toEqual([
      expect.objectContaining({
        external_product_id: "P1",
        result: "needs_confirmation",
        link_id: "splink_P1",
      }),
    ])
    expect(out.counts.gtin_needs_confirmation).toBe(1)
    // Held, not applied: the link keeps its known product but gets no content.
    expect(held.writes[0][0]).toMatchObject({
      last_result: "needs_confirmation",
      product_id: "prod_P1",
    })
    expect(held.writes[0][0].content).toBeUndefined()
    expect(held.links.proposeMatchCandidates).toHaveBeenCalledWith([])

    const confirmed = setup({ stored })
    mockRunImport.mockResolvedValueOnce(
      report([rec("P1", { action: "update" })])
    )
    await confirmed.sync.applyProducts("acme-test", [product("P1")], {
      ...OPTS,
      confirm_updates: true,
    })
    expect(
      JSON.parse(mockRunImport.mock.calls[1][1].content).products
    ).toHaveLength(1)
  })

  it("does not link a record the catalogue did not take and the link does not know", async () => {
    const { sync, links } = setup()
    mockRunImport.mockResolvedValueOnce(
      report([
        rec("P1", {
          action: "conflict",
          result: "failed",
          product_id: undefined,
        }),
      ])
    )
    const out = await sync.applyProducts("acme-test", [product("P1")], OPTS)
    expect(links.saveLinks).not.toHaveBeenCalled()
    expect(out.results).toEqual([
      { external_product_id: "P1", result: "failed" },
    ])
  })

  it("records an importer rejection as quarantine with contract codes", async () => {
    const { sync } = setup()
    mockRunImport.mockResolvedValueOnce(
      report([
        rec("P1", {
          action: "invalid",
          result: "failed",
          errors: [
            {
              code: "invalid_sku",
              path: "variants[0].sku",
              message: "bad sku",
            },
            { code: "brand_new_code", path: "x", message: "m" },
          ],
        }),
      ])
    )
    const out = await sync.applyProducts("acme-test", [product("P1")], OPTS)
    expect(out.quarantine[0].errors).toEqual([
      {
        code: "invalid_identifier",
        path: "variants[0].sku",
        message: "bad sku",
      },
      { code: "schema_invalid", path: "x", message: "m" },
    ])
  })

  it("records the quarantine codes on a product that is already linked", async () => {
    const stored = {
      P1: {
        external_product_id: "P1",
        product_id: "prod_P1",
        source_updated_at: new Date("2026-11-01T00:00:00Z"),
        variants: [],
      },
    }
    const { sync, writes } = setup({ stored })
    mockRunImport.mockResolvedValueOnce(
      report([
        rec("P1", {
          action: "invalid",
          result: "failed",
          errors: [{ code: "invalid_price", path: "p", message: "m" }],
        }),
      ])
    )
    await sync.applyProducts("acme-test", [product("P1")], OPTS)
    expect(writes[0][0]).toMatchObject({
      external_product_id: "P1",
      product_id: "prod_P1",
      variants: [],
      last_result: "quarantined",
      quarantine: ["invalid_amount"],
      source_updated_at: new Date("2026-11-01T00:00:00Z"),
    })
    expect(writes[0][0].content).toBeUndefined()
  })

  it("marks products failed when the report is fatal or lacks them", async () => {
    const { sync, links } = setup()
    mockRunImport.mockResolvedValueOnce(
      report([rec("P1")], {
        fatal: { code: "lock_unavailable", message: "x" },
        status: "failed",
      })
    )
    const out = await sync.applyProducts(
      "acme-test",
      [product("P1"), product("P2")],
      OPTS
    )
    expect(out.status).toBe("failed")
    expect(out.results).toEqual([
      { external_product_id: "P1", result: "failed" },
      { external_product_id: "P2", result: "failed" },
    ])
    expect(links.saveLinks).not.toHaveBeenCalled()
  })

  it("splits a large batch into chunks and reports a partial result", async () => {
    const { sync } = setup()
    const many = Array.from({ length: CHUNK.products + 1 }, (_, i) =>
      product(`P${i}`)
    )
    mockRunImport.mockImplementation(async (_c, input) =>
      report(
        JSON.parse(input.content).products.map((p: any) => rec(p.external_id)),
        { id: `cirun_${mockRunImport.mock.calls.length}` }
      )
    )
    mockRunImport.mockImplementationOnce(async (_c, input) =>
      report(
        JSON.parse(input.content).products.map((p: any) => rec(p.external_id)),
        { id: "cirun_1", status: "failed" }
      )
    )
    const out = await sync.applyProducts("acme-test", many, OPTS)
    expect(mockRunImport).toHaveBeenCalledTimes(2)
    expect(
      mockRunImport.mock.calls.map(
        (c) => JSON.parse(c[1].content).products.length
      )
    ).toEqual([CHUNK.products, 1])
    expect(out.catalogue_import_run_ids).toEqual(["cirun_1", "cirun_2"])
    expect(out.catalogue_import_run_id).toBe("cirun_2")
    expect(out.status).toBe("partial")
    expect(out.results).toHaveLength(CHUNK.products + 1)
  })

  it("reports a partial import when a run says so", async () => {
    const { sync } = setup()
    mockRunImport.mockResolvedValueOnce(
      report([rec("P1")], { status: "partial" })
    )
    const out = await sync.applyProducts("acme-test", [product("P1")], OPTS)
    expect(out.status).toBe("partial")
  })

  it("uses safe defaults without registry rules and reads hosts from the environment", async () => {
    const links = setup().links
    const registry: Record<string, unknown> = {
      supplier_catalogue: links,
      query: { graph: async () => ({ data: [] }) },
    }
    const sync = new SupplierCatalogueSync({
      resolve: (k: string) => registry[k],
    } as any)
    mockRunImport.mockResolvedValueOnce(report([]))
    const out = await sync.applyProducts("acme-test", [product("P1")], {
      ...OPTS,
      apply: false,
    })
    // No currency list and no allowed image host: the record is quarantined.
    expect(out.quarantine).toHaveLength(1)
    expect(out.counts.quarantined).toBe(1)
  })
})
