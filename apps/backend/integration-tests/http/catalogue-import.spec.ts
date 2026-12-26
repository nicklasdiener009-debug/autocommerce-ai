import { readFileSync } from "node:fs"
import { join } from "node:path"
import { withGpsr } from "../fixtures/gpsr"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createSalesChannelsWorkflow,
  linkProductsToSalesChannelWorkflow,
} from "@medusajs/medusa/core-flows"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { runImport } from "../../src/modules/catalogue-import/lib/run"

/**
 * Catalogue import integration tests (docs/architecture/catalogue-import.md
 * section 9). Real Postgres and Redis, standard Medusa workflows, synthetic
 * feeds only. Each test uses its own source id so tests stay independent.
 */

applyTestEnv()
// High ceiling so the suite itself never trips the limit; one test lowers it.
process.env.CATALOGUE_IMPORT_RATE_LIMIT = "1000"
jest.setTimeout(180 * 1000)

const SAMPLES = join(__dirname, "../../src/scripts/catalogue-samples")
const sample = () =>
  withGpsr(
    JSON.parse(readFileSync(join(SAMPLES, "demo-supplier.json"), "utf8"))
  )
const IMPORT = "/admin/ac/catalogue-import"

/** The JSON sample under a new source, with SKUs made unique for it. */
function feedFor(source: string) {
  const f = sample()
  f.source.id = source
  for (const p of f.products) {
    p.external_id = `${source}-${p.external_id}`
    for (const v of p.variants) {
      v.external_id = `${source}-${v.external_id}`
      v.sku = `${source}-${v.sku}`.toUpperCase()
    }
  }
  return f
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }

    const importFeed = (feed: unknown, flags: Record<string, boolean> = {}) =>
      api.post(
        IMPORT,
        { format: "json", content: JSON.stringify(feed), ...flags },
        { ...ok, ...admin }
      )

    /** B127-07: default handles are random, so tests look them up. */
    async function importedHandle(source: string, ext: string) {
      const p = (await productsOf(source)).find(
        (x: any) => x.external_id === `${source}:${ext}`
      )
      return p!.handle as string
    }

    async function productsOf(source: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: [
          "id",
          "external_id",
          "status",
          "handle",
          "variants.sku",
          "variants.price_set.prices.amount",
          "sales_channels.id",
        ],
        filters: { external_id: { $like: `${source}:%` } },
      })
      return data as any[]
    }

    /** Sorted sales channel ids linked to a product (AG-007-06). */
    const channelsOf = (p: any): string[] =>
      (p.sales_channels ?? []).map((sc: any) => sc.id).sort()

    async function stockOf(sku: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["inventory_items.inventory_item_id"],
        filters: { sku },
      })
      const item = (data[0] as any).inventory_items[0].inventory_item_id
      const [level] = await container
        .resolve(Modules.INVENTORY)
        .listInventoryLevels({
          inventory_item_id: item,
          location_id: seed.stock_location_id,
        })
      return Number(level.stocked_quantity)
    }

    const storeGet = (path: string, locale = "nl-NL") =>
      api.get(path, {
        ...ok,
        headers: {
          "x-publishable-api-key": seed.publishable_key,
          "x-medusa-locale": locale,
        },
      })

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "import-admin@example.test" })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [
            { provider: "emailpass", entity_id: "import-admin@example.test" },
          ],
          app_metadata: { user_id: user.id },
        })
      const token = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: identity.id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      admin = { headers: { authorization: `Bearer ${token}` } }
    })

    describe("access", () => {
      it("answers 401 without admin authentication or with a store key, and has no store route", async () => {
        const body = {
          format: "json",
          content: JSON.stringify(feedFor("auth-src")),
        }
        expect((await api.post(IMPORT, body, ok)).status).toBe(401)
        expect(
          (
            await api.post(IMPORT, body, {
              ...ok,
              headers: { "x-publishable-api-key": seed.publishable_key },
            })
          ).status
        ).toBe(401)
        expect((await api.get(`${IMPORT}/runs`, ok)).status).toBe(401)
        expect((await api.get(`${IMPORT}/runs/cimp_x`, ok)).status).toBe(401)
        const storeRoute = await api.post("/store/ac/catalogue-import", body, {
          ...ok,
          headers: { "x-publishable-api-key": seed.publishable_key },
        })
        expect(storeRoute.status).toBe(404)
        expect(await productsOf("auth-src")).toEqual([])
      })

      it("rejects a client-supplied plan or unknown body fields", async () => {
        const res = await api.post(
          IMPORT,
          {
            format: "json",
            content: JSON.stringify(feedFor("plan-src")),
            apply: true,
            records: [{ action: "create" }],
          },
          { ...ok, ...admin }
        )
        expect(res.status).toBe(400)
        expect(res.data.code).toBe("invalid_request")
        expect(await productsOf("plan-src")).toEqual([])
      })
      it("answers 429 with Retry-After over the shared rate limit", async () => {
        const previous = process.env.CATALOGUE_IMPORT_RATE_LIMIT
        process.env.CATALOGUE_IMPORT_RATE_LIMIT = "1"
        try {
          const statuses: number[] = []
          let limited: any
          for (let i = 0; i < 3; i++) {
            const r = await api.get(`${IMPORT}/runs`, { ...ok, ...admin })
            statuses.push(r.status)
            if (r.status === 429) limited = r
          }
          expect(statuses[statuses.length - 1]).toBe(429)
          expect(limited.data).toEqual({
            code: "rate_limited",
            message: "Too many requests",
          })
          expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0)
          const post = await importFeed(feedFor("limit-src"), { apply: true })
          expect(post.status).toBe(429)
          expect(await productsOf("limit-src")).toEqual([])
        } finally {
          if (previous === undefined)
            delete process.env.CATALOGUE_IMPORT_RATE_LIMIT
          else process.env.CATALOGUE_IMPORT_RATE_LIMIT = previous
        }
      })
    })

    describe("import", () => {
      it("previews without writing, then applies, then is a no-op on repeat", async () => {
        const feed = feedFor("first-src")
        const preview = await importFeed(feed)
        expect(preview.status).toBe(200)
        expect(preview.data.report).toMatchObject({
          mode: "preview",
          status: "completed",
        })
        expect(preview.data.report.counts).toMatchObject({
          create: 2,
          would_apply: 2,
          applied: 0,
        })
        expect(await productsOf("first-src")).toEqual([])

        const applied = await importFeed(feed, { apply: true, publish: true })
        expect(applied.status).toBe(200)
        expect(applied.data.report.counts).toMatchObject({
          create: 2,
          applied: 2,
          failed: 0,
        })
        const products = await productsOf("first-src")
        expect(products).toHaveLength(2)
        expect(
          products.find((p) => p.external_id === "first-src:first-src-DS-1001")
            .status
        ).toBe("published")
        expect(
          products.find((p) => p.external_id === "first-src:first-src-DS-1002")
            .status
        ).toBe("draft")
        // AG-007-06: the draft has no channel link; the published one only the import's.
        const linksOf = async () =>
          Object.fromEntries(
            (await productsOf("first-src")).map((p) => [
              p.external_id,
              channelsOf(p),
            ])
          )
        expect(await linksOf()).toEqual({
          "first-src:first-src-DS-1001": [seed.sales_channel_id],
          "first-src:first-src-DS-1002": [],
        })

        // Storefront view: the published product shows in NL with its price; the draft never does.
        const imported = await productsOf("first-src")
        const handleFor = (ext: string) =>
          imported.find((p: any) => p.external_id === `first-src:${ext}`)!
            .handle as string
        const handle = handleFor("first-src-DS-1001")
        // B127-07: the default handle never carries the source or supplier id.
        for (const p of imported)
          expect(p.handle).not.toMatch(/first-src|ds-100/)
        const nl = await storeGet(
          `/store/products?handle=${handle}&region_id=${seed.region_ids.nl}&fields=*variants.calculated_price`
        )
        expect(nl.status).toBe(200)
        expect(nl.data.products).toHaveLength(1)
        expect(nl.data.products[0].title).toBe("Import-testbeker")
        expect(
          nl.data.products[0].variants[0].calculated_price.calculated_amount
        ).toBe(9.95)
        const de = await storeGet(
          `/store/products?handle=${handle}&region_id=${seed.region_ids.de}`,
          "de-DE"
        )
        expect(de.data.products[0].title).toBe("Import-Testbecher")
        const draft = await storeGet(
          `/store/products?handle=${handleFor("first-src-DS-1002")}`
        )
        expect(draft.data.products).toHaveLength(0)
        expect(await stockOf("FIRST-SRC-DS-1001-WHT")).toBe(25)

        const again = await importFeed(feed, {
          apply: true,
          publish: true,
          confirm_updates: true,
        })
        expect(again.data.report.counts).toMatchObject({
          unchanged: 2,
          applied: 0,
        })
        expect(await productsOf("first-src")).toHaveLength(2)
        expect(await linksOf()).toEqual({
          "first-src:first-src-DS-1001": [seed.sales_channel_id],
          "first-src:first-src-DS-1002": [],
        })

        // The run is stored and exported as CSV.
        const run = await api.get(`${IMPORT}/runs/${applied.data.report.id}`, {
          ...ok,
          ...admin,
        })
        expect(run.status).toBe(200)
        expect(run.data.report.counts.applied).toBe(2)
        const csv = await api.get(
          `${IMPORT}/runs/${applied.data.report.id}?format=csv`,
          { ...ok, ...admin }
        )
        expect(csv.headers["content-type"]).toMatch(/text\/csv/)
        expect(csv.data).toContain("first-src-DS-1001,create,applied")
        const list = await api.get(`${IMPORT}/runs`, { ...ok, ...admin })
        expect(
          list.data.runs.some((r: any) => r.id === applied.data.report.id)
        ).toBe(true)
      })

      it("applies stock-only updates directly and price updates only with confirmation", async () => {
        const feed = feedFor("upd-src")
        await importFeed(feed, { apply: true, publish: true })

        feed.products[0].variants[0].stock = 4
        const stockRun = await importFeed(feed, { apply: true })
        expect(stockRun.data.report.records[0]).toMatchObject({
          action: "update_minor",
          result: "applied",
        })
        expect(await stockOf("UPD-SRC-DS-1001-WHT")).toBe(4)

        feed.products[0].variants[0].prices[0].amount = "11.50"
        feed.products[0].content["nl-NL"].title = "Import-testbeker (nieuw)"
        const unconfirmed = await importFeed(feed, { apply: true })
        expect(unconfirmed.data.report.records[0]).toMatchObject({
          action: "update",
          result: "needs_confirmation",
        })
        let [p] = (await productsOf("upd-src")).filter((x) =>
          x.external_id.endsWith("DS-1001")
        )
        const price = (q: any) =>
          Number(
            q.variants.find((v: any) => v.sku === "UPD-SRC-DS-1001-WHT")
              .price_set.prices[0].amount
          )
        expect(price(p)).toBe(9.95)

        const confirmed = await importFeed(feed, {
          apply: true,
          confirm_updates: true,
        })
        expect(confirmed.data.report.records[0]).toMatchObject({
          action: "update",
          result: "applied",
        })
        ;[p] = (await productsOf("upd-src")).filter((x) =>
          x.external_id.endsWith("DS-1001")
        )
        expect(price(p)).toBe(11.5)
        const nl = await storeGet(
          `/store/products?handle=${await importedHandle("upd-src", "upd-src-DS-1001")}&region_id=${seed.region_ids.nl}`
        )
        expect(nl.data.products[0].title).toBe("Import-testbeker (nieuw)")
        // Variants absent from a later feed are kept.
        feed.products[0].variants.pop()
        const partialFeed = await importFeed(feed, {
          apply: true,
          confirm_updates: true,
        })
        expect(
          partialFeed.data.report.records[0].warnings.map((w: any) => w.code)
        ).toContain("not_in_feed")
        ;[p] = (await productsOf("upd-src")).filter((x) =>
          x.external_id.endsWith("DS-1001")
        )
        expect(p.variants).toHaveLength(2)
      })

      it("never touches seed products and reports invalid records", async () => {
        const feed = feedFor("conflict-src")
        feed.products[0].handle = "demo-mug"
        feed.products[1].variants[0].prices[0].currency = "usd"
        const res = await importFeed(feed, {
          apply: true,
          confirm_updates: true,
          publish: true,
        })
        expect(
          res.data.report.records.map((r: any) => [r.action, r.result])
        ).toEqual([
          ["conflict", "blocked"],
          ["invalid", "blocked"],
        ])
        expect(res.data.report.records[0].errors[0].code).toBe("handle_taken")
        expect(res.data.report.records[1].errors[0].code).toBe(
          "invalid_currency"
        )
        expect(await productsOf("conflict-src")).toEqual([])
        const mug = await storeGet(
          `/store/products?handle=demo-mug&region_id=${seed.region_ids.nl}`
        )
        expect(mug.data.products[0].title).toBe("Demo-mok")
        expect(mug.data.products[0].external_id ?? null).toBeNull()
      })

      it("rejects malformed input with a clean error", async () => {
        const res = await api.post(
          IMPORT,
          { format: "json", content: "{ not json" },
          { ...ok, ...admin }
        )
        expect(res.status).toBe(400)
        expect(res.data.report.fatal).toEqual({
          code: "parse_error",
          message: "file is not valid JSON",
        })
        const csv = await api.post(
          IMPORT,
          { format: "csv", content: 'a,"b\n' },
          { ...ok, ...admin }
        )
        expect(csv.status).toBe(400)
        expect(JSON.stringify(csv.data)).not.toMatch(
          /node_modules|\/home\/|at .*\.ts/
        )
      })

      it("reports a partial failure honestly and recovers by re-running the file", async () => {
        const feed = feedFor("fail-src")
        const translation = container.resolve(Modules.TRANSLATION) as any
        const spy = jest
          .spyOn(translation, "createTranslations")
          .mockRejectedValueOnce(new Error("simulated translation outage"))
        const first = await importFeed(feed, { apply: true, publish: true })
        spy.mockRestore()
        expect(first.data.report.status).toBe("partial")
        expect(first.data.report.records.map((r: any) => r.result)).toEqual([
          "failed",
          "applied",
        ])
        expect(first.data.report.records[0].errors[0]).toMatchObject({
          code: "apply_failed",
          message: "unexpected_error",
        })
        expect(JSON.stringify(first.data)).not.toContain(
          "simulated translation outage"
        )
        // AG7-02: the failed product was never published, so shoppers never
        // see it half-written (no NL translation, no stock).
        const failed = (await productsOf("fail-src")).find((x) =>
          x.external_id.endsWith("DS-1001")
        )
        expect(failed.status).toBe("draft")
        expect(channelsOf(failed)).toEqual([])
        const hidden = await storeGet(
          `/store/products?handle=${await importedHandle("fail-src", "fail-src-DS-1001")}&region_id=${seed.region_ids.nl}`
        )
        expect(hidden.data.products).toHaveLength(0)

        const second = await importFeed(feed, { apply: true, publish: true })
        expect(second.data.report.status).toBe("completed")
        expect(second.data.report.records[0]).toMatchObject({
          action: "update_minor",
          result: "applied",
        })
        expect(second.data.report.records[1].action).toBe("unchanged")
        expect(await productsOf("fail-src")).toHaveLength(2)
        const nl = await storeGet(
          `/store/products?handle=${await importedHandle("fail-src", "fail-src-DS-1001")}&region_id=${seed.region_ids.nl}`
        )
        expect(nl.data.products[0].title).toBe("Import-testbeker")
        const repaired = (await productsOf("fail-src")).find((x) =>
          x.external_id.endsWith("DS-1001")
        )
        expect(channelsOf(repaired)).toEqual([seed.sales_channel_id])

        const third = await importFeed(feed, { apply: true, publish: true })
        expect(third.data.report.counts).toMatchObject({
          unchanged: 2,
          applied: 0,
        })
      })

      it("keeps a live product live when the feed has no status (AG7-04)", async () => {
        const feed = feedFor("keep-src")
        await importFeed(feed, { apply: true, publish: true })
        delete feed.products[0].status
        feed.products[0].variants[0].prices[0].amount = "12.00"
        const res = await importFeed(feed, {
          apply: true,
          confirm_updates: true,
        })
        expect(res.data.report.records[0]).toMatchObject({
          action: "update",
          result: "applied",
        })
        expect(
          res.data.report.records[0].changes.map((c: any) => c.field)
        ).not.toContain("status")
        const [p] = (await productsOf("keep-src")).filter((x) =>
          x.external_id.endsWith("DS-1001")
        )
        expect(p.status).toBe("published")
        // Only an explicit draft unpublishes, and only with confirmation.
        feed.products[0].status = "draft"
        const unconfirmed = await importFeed(feed, { apply: true })
        expect(unconfirmed.data.report.records[0].result).toBe(
          "needs_confirmation"
        )
        const confirmed = await importFeed(feed, {
          apply: true,
          confirm_updates: true,
        })
        expect(confirmed.data.report.records[0].result).toBe("applied")
        const [q] = (await productsOf("keep-src")).filter((x) =>
          x.external_id.endsWith("DS-1001")
        )
        expect(q.status).toBe("draft")
      })

      it("creates drafts without a channel link and publishing adds only its own channel (AG-007-06)", async () => {
        const feed = feedFor("link-src")
        // Without the publish flag every record becomes a draft.
        const drafts = await importFeed(feed, { apply: true })
        expect(drafts.data.report.counts).toMatchObject({
          create: 2,
          applied: 2,
        })
        let products = await productsOf("link-src")
        expect(products).toHaveLength(2)
        for (const p of products) {
          expect(p.status).toBe("draft")
          expect(channelsOf(p)).toEqual([])
        }
        const one = products.find((p) => p.external_id.endsWith("DS-1001"))
        const two = products.find((p) => p.external_id.endsWith("DS-1002"))

        // Re-running, also with changes, keeps the drafts unlinked.
        const rerun = await importFeed(feed, { apply: true })
        expect(rerun.data.report.counts).toMatchObject({ unchanged: 2 })
        feed.products[1].variants[0].stock = 3
        feed.products[1].content["nl-NL"].title = "Gewijzigd concept"
        const changed = await importFeed(feed, {
          apply: true,
          confirm_updates: true,
        })
        expect(changed.data.report.records[1].result).toBe("applied")
        products = await productsOf("link-src")
        for (const p of products) expect(channelsOf(p)).toEqual([])

        // Another store's channel links the first draft (as its own approval would).
        const {
          result: [other],
        } = await createSalesChannelsWorkflow(container).run({
          input: { salesChannelsData: [{ name: "AG-007-06 other store" }] },
        })
        await linkProductsToSalesChannelWorkflow(container).run({
          input: { id: other.id, add: [one.id] },
        })

        // Publishing adds the import's channel and leaves the other link in place.
        const published = await importFeed(feed, {
          apply: true,
          publish: true,
          confirm_updates: true,
        })
        expect(published.data.report.records[0]).toMatchObject({
          result: "applied",
        })
        products = await productsOf("link-src")
        const p1 = products.find((p) => p.id === one.id)
        const p2 = products.find((p) => p.id === two.id)
        expect(p1.status).toBe("published")
        expect(channelsOf(p1)).toEqual([seed.sales_channel_id, other.id].sort())
        // The feed's draft record stays a draft without any link.
        expect(p2.status).toBe("draft")
        expect(channelsOf(p2)).toEqual([])
        const nl = await storeGet(
          `/store/products?handle=${await importedHandle("link-src", "link-src-DS-1001")}&region_id=${seed.region_ids.nl}`
        )
        expect(nl.data.products).toHaveLength(1)

        // A repeat publish run adds nothing and removes nothing.
        const again = await importFeed(feed, {
          apply: true,
          publish: true,
          confirm_updates: true,
        })
        expect(again.data.report.counts).toMatchObject({
          unchanged: 2,
          applied: 0,
        })
        products = await productsOf("link-src")
        expect(channelsOf(products.find((p) => p.id === one.id))).toEqual(
          [seed.sales_channel_id, other.id].sort()
        )
        expect(channelsOf(products.find((p) => p.id === two.id))).toEqual([])
      })

      it("refuses to import into a store's channel (S-03)", async () => {
        const {
          result: [storeChannel],
        } = await createSalesChannelsWorkflow(container).run({
          input: { salesChannelsData: [{ name: "AG-007-14 store channel" }] },
        })
        await container.resolve<any>(STORE_LAUNCH_MODULE).insertStoreProfile({
          sales_channel_id: storeChannel.id,
          publishable_key_id: "apk_ag00714",
          price_list_id: "plist_ag00714",
          market: "nl",
          locales: ["nl"],
          storefront_url: "https://store.example.test",
        })
        const env = {
          ...process.env,
          CATALOGUE_IMPORT_SALES_CHANNEL: "AG-007-14 store channel",
        }
        const content = JSON.stringify(feedFor("store-chan-src"))
        for (const flags of [{}, { apply: true, publish: true }]) {
          const r = await runImport(
            container,
            { content, format: "json", ...flags },
            env
          )
          expect(r.status).toBe("failed")
          expect(r.fatal?.code).toBe("import_target_is_store_channel")
        }
        expect(await productsOf("store-chan-src")).toHaveLength(0)
        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({
          entity: "sales_channel",
          fields: ["id", "products.id"],
          filters: { id: storeChannel.id },
        })
        expect((data[0] as any).products ?? []).toHaveLength(0)
      })

      it("does not update a product that sells in a store (lead review of S-03)", async () => {
        const feed = feedFor("linked-src")
        // First import without the second colour, so a re-import can add it.
        const blue = feed.products[0].variants.pop()!
        await importFeed(feed, { apply: true, publish: true })
        const [before] = (await productsOf("linked-src")).filter((x) =>
          x.external_id.endsWith(feed.products[0].external_id)
        )
        const {
          result: [storeChannel],
        } = await createSalesChannelsWorkflow(container).run({
          input: { salesChannelsData: [{ name: "linked-src store channel" }] },
        })
        await container.resolve<any>(STORE_LAUNCH_MODULE).insertStoreProfile({
          sales_channel_id: storeChannel.id,
          publishable_key_id: "apk_linkedsrc",
          price_list_id: "plist_linkedsrc",
          market: "nl",
          locales: ["nl"],
          storefront_url: "https://linked.example.test",
        })
        await linkProductsToSalesChannelWorkflow(container).run({
          input: { id: storeChannel.id, add: [before.id] },
        })

        feed.products[0].variants.push(blue)
        const run = await importFeed(feed, {
          apply: true,
          confirm_updates: true,
        })
        const rec = run.data.report.records.find(
          (r: any) => r.external_id === feed.products[0].external_id
        )
        expect(rec.result).toBe("failed")
        expect(rec.errors.map((e: any) => e.code)).toEqual([
          "store_linked_product",
        ])
        const [after] = (await productsOf("linked-src")).filter(
          (x) => x.id === before.id
        )
        expect(after.variants).toHaveLength(before.variants.length)
        expect(after.status).toBe(before.status)
      })

      it("lets only one apply per source run at a time (no duplicates)", async () => {
        const feed = feedFor("lock-src")
        const content = JSON.stringify(feed)
        const results = await Promise.all([
          runImport(container, { content, format: "json", apply: true }),
          runImport(container, { content, format: "json", apply: true }),
        ])
        const codes = results.map((r) => r.fatal?.code ?? r.status).sort()
        expect(codes).toEqual(["completed", "import_in_progress"])
        expect(await productsOf("lock-src")).toHaveLength(2)
        // The lock is released afterwards; a later apply re-plans from fresh state.
        const later = await runImport(container, {
          content,
          format: "json",
          apply: true,
        })
        expect(later.status).toBe("completed")
        expect(later.counts).toMatchObject({ unchanged: 2, create: 0 })
      })

      it("keeps the seed catalogue visible", async () => {
        const res = await storeGet(
          `/store/products?region_id=${seed.region_ids.nl}&limit=100`
        )
        const handles = res.data.products.map((p: any) => p.handle)
        expect(handles).toEqual(
          expect.arrayContaining(["demo-mug", "demo-t-shirt"])
        )
        expect(handles).not.toContain("demo-poster")
      })
    })
  },
})
