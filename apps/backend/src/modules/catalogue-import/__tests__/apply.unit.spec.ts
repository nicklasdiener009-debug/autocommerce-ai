import { readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * IR-248 M1/M2 (B168-10): apply keeps product safety info (ac_safety) and the
 * image-source fingerprint (ac_import.images_src) across every metadata write.
 * Medusa replaces product metadata on update, so each write must carry both.
 */
const mockWrites: any[] = []
const mockCreates: any[] = []
jest.mock("@medusajs/medusa/core-flows", () => {
  const noop = () => ({ run: async () => ({ result: [] }) })
  return {
    createInventoryLevelsWorkflow: noop,
    createProductCategoriesWorkflow: noop,
    createProductsWorkflow: () => ({
      run: async ({ input }: any) => {
        mockCreates.push(input)
        return { result: [{ id: "prod_new" }] }
      },
    }),
    createProductVariantsWorkflow: noop,
    linkProductsToSalesChannelWorkflow: noop,
    updateInventoryLevelsWorkflow: noop,
    updateProductsWorkflow: () => ({
      run: async ({ input }: any) => {
        mockWrites.push(input.products[0])
        return { result: [] }
      },
    }),
    updateProductVariantsWorkflow: noop,
  }
})
jest.mock("../lib/state", () => ({
  ...jest.requireActual("../lib/state"),
  assertNotStoreChannel: async () => undefined,
}))

import { applyCreate, applyUpdate } from "../lib/apply"
import { parseFeed } from "../lib/parse"
import { validateFeed } from "../lib/validate"
import { imagesSource } from "../lib/update-images"

const sample = () =>
  JSON.parse(
    readFileSync(
      join(__dirname, "../../../scripts/catalogue-samples/demo-supplier.json"),
      "utf8"
    )
  )
const SAFETY = {
  manufacturer: {
    name: "Maker",
    address: "1 Example Road, City",
    contact: "safety@maker.example.test",
    country: "NL",
  },
}
const NEW_SAFETY = {
  manufacturer: { ...SAFETY.manufacturer, name: "New Maker" },
}
const feedProduct = (over: Record<string, unknown>) => {
  const f = sample()
  Object.assign(f.products[0], over)
  const r = validateFeed(parseFeed(JSON.stringify(f), "json"), {
    imageHosts: ["img.example.test"],
  })
  return r.valid[0].product
}

const container = {
  resolve: (key: string) => {
    if (key === "query")
      return {
        graph: async () => ({
          data: [
            {
              id: "x",
              variants: [],
              options: [],
              sales_channels: [{ id: "sc_1" }],
            },
          ],
        }),
      }
    return {
      listTranslations: async () => [],
      createTranslations: async () => undefined,
      updateTranslations: async () => undefined,
    }
  },
} as any

const ctx = (over: Record<string, unknown> = {}) => ({
  container,
  sourceId: "src_1",
  targets: {
    sales_channel_id: "sc_1",
    shipping_profile_id: "sp_1",
    stock_location_id: "sl_1",
  },
  categoryIds: new Map<string, string>(),
  ...over,
})

const existing = (meta: Record<string, unknown>, status = "published") =>
  ({
    id: "prod_1",
    external_id: "src_1:x",
    handle: "h",
    title: "t",
    subtitle: null,
    description: null,
    status,
    thumbnail: null,
    images: [],
    category_handles: [],
    options: [],
    variants: [],
    metadata: meta,
  }) as any

const rec = (fields: string[], target: "draft" | "published") =>
  ({
    index: 0,
    external_id: "x",
    action: "update",
    result: "updated",
    target_status: target,
    changes: fields.map((field) => ({ field, target: "x", new: "changed" })),
    errors: [],
    warnings: [],
  }) as any

beforeEach(() => {
  mockWrites.length = 0
  mockCreates.length = 0
})

describe("apply keeps ac_safety and images_src (IR-248)", () => {
  it("create + publish in one run: the publish write still carries ac_safety", async () => {
    const p = feedProduct({ safety: SAFETY })
    await applyCreate(ctx() as any, p, {
      ...rec([], "published"),
      action: "create",
      handle: "h",
    })
    expect(mockCreates[0].products[0].metadata.ac_safety).toEqual(SAFETY)
    const publish = mockWrites.find((w) => w.status === "published")
    expect(publish.metadata.ac_safety).toEqual(SAFETY)
  })

  it("update with changed safety and new images keeps ac_safety and updates images_src", async () => {
    const p = feedProduct({
      safety: NEW_SAFETY,
      images: ["https://img.example.test/new.jpg"],
    })
    const mirror = async (urls: string[]) => urls.map((u) => `/m/${u.length}`)
    await applyUpdate(
      ctx({ mirror }) as any,
      p,
      existing({
        ac_safety: SAFETY,
        ac_import: { source: "src_1", images_src: "old" },
      }),
      rec(["safety", "images"], "published")
    )
    const imageWrite = mockWrites.find((w) => w.images)
    expect(imageWrite.metadata.ac_safety).toEqual(NEW_SAFETY)
    expect(imageWrite.metadata.ac_import.images_src).toBe(
      imagesSource(p.images)
    )
    expect(imageWrite.metadata.ac_import.images_src).not.toBe("old")
  })

  it("update of safety only keeps images_src and mockWrites the new safety once", async () => {
    const p = feedProduct({ safety: NEW_SAFETY })
    await applyUpdate(
      ctx() as any,
      p,
      existing({
        ac_safety: SAFETY,
        ac_import: { source: "src_1", images_src: "keep" },
      }),
      rec(["safety"], "published")
    )
    expect(mockWrites).toHaveLength(1)
    expect(mockWrites[0].metadata.ac_safety).toEqual(NEW_SAFETY)
    expect(mockWrites[0].metadata.ac_import).toEqual({
      source: "src_1",
      images_src: "keep",
    })
  })

  it("pending publish with a safety change: both metadata writes carry the new safety and images_src", async () => {
    const p = feedProduct({ safety: NEW_SAFETY })
    await applyUpdate(
      ctx() as any,
      p,
      existing(
        {
          ac_safety: SAFETY,
          ac_import: { source: "src_1", images_src: "keep" },
        },
        "draft"
      ),
      rec(["safety", "status"], "published")
    )
    for (const w of mockWrites.filter((x) => x.metadata)) {
      expect(w.metadata.ac_safety).toEqual(NEW_SAFETY)
      expect(w.metadata.ac_import.images_src).toBe("keep")
    }
    expect(mockWrites[mockWrites.length - 1].status).toBe("published")
  })

  it("a safety change on a feed without safety writes nothing extra (IR-248 L1)", async () => {
    const p = feedProduct({ safety: undefined })
    await applyUpdate(
      ctx() as any,
      p,
      existing({ ac_safety: SAFETY }),
      rec(["safety"], "published")
    )
    expect(mockWrites).toHaveLength(0)
  })
})
