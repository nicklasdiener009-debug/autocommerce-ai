import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createProductCategoriesWorkflow,
  linkProductsToSalesChannelWorkflow,
  updateProductsWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { SupplierTestServer, acmeCatalogue } from "../fixtures/supplier-server"
import { translateOptionTitles } from "../fixtures/option-titles"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import lifecycleBackfill from "../../src/scripts/lifecycle-backfill"
import researchGenerate from "../../src/scripts/research-generate"
import researchScore from "../../src/scripts/research-score"
import { acmeTestSupplier } from "../../src/lib/supplier/connectors/examples/acme-test"
import { containerLaunchDeps } from "../../src/lib/launch/publish/medusa"
import type { LaunchDeps } from "../../src/lib/launch/publish/ports"
import {
  publicationLockKey,
  publish,
  unpublish,
} from "../../src/lib/launch/publish/publish"
import { medusaLock } from "../../src/lib/supplier/orchestrator/lock"
import { recoverPublications } from "../../src/lib/launch/publish/recovery"
import { LIFECYCLE_MODULE } from "../../src/modules/lifecycle"
import { messagePauseCheck } from "../../src/modules/notifications/container"
import { pauseStatus } from "../../src/lib/ops/pause-guard"
import { SUPPLIER_CATALOGUE_MODULE } from "../../src/modules/supplier-catalogue"
import { SUPPLIER_MODULE } from "../../src/modules/supplier"
import {
  STORE_LAUNCH_MODULE,
  storeSetup,
} from "../../src/modules/store-launch/setup"

/**
 * Launch packages, approvals, publication, unpublication, rollback and the
 * recovery job (PROMPT-007 AG-007-07, product-lifecycle.md section 7.2) on
 * real Medusa. A synthetic supplier feed goes through the real pipeline,
 * back-fill and research to state 4, as in validation.spec.ts. Store A sells
 * in NL, store B in DE, each with its own `override` price list; both are
 * created through /admin/ac/stores, restarted and switched on in beforeAll.
 * The runner restores the database after every test.
 *
 * Needs the store-pricing entries in src/api/middlewares.ts (wave 1).
 */

applyTestEnv()
// The catalogue read cache (AG-015-46) would serve a shopper price the launch
// steps below have just changed: this spec reads prices after every step.
process.env.STORE_READ_CACHE_TTL_MS = "0"
process.env.SUPPLIER_ADMIN_RATE_LIMIT = "1000"
process.env.VALIDATION_ADMIN_RATE_LIMIT = "1000"
process.env.STORES_ADMIN_RATE_LIMIT = "1000"
process.env.LAUNCH_ADMIN_RATE_LIMIT = "1000"
process.env.GOVERNANCE_ADMIN_RATE_LIMIT = "1000"
process.env.SUPPLIER_TEST_ALLOW_LOCALHOST = "1"
process.env.CATALOGUE_IMAGE_HOSTS = "img.example.test"
process.env.SUPPLIER_ACME_LAUNCH__API_KEY = "fixture-only-secret"
jest.setTimeout(300 * 1000)

/** Not shared: another spec's app can stop before it releases its Redis lock. */
const SUPPLIER_ID = "acme-launch"
const FEES = { payment_fee_bp: "200", payment_fee_fixed_minor: "25" }
/** Store prices in minor units. */
const PRICE_A = 3995
const PRICE_B = 4495

type Store = {
  id: string
  sales_channel_id: string
  publishable_key_id: string
  price_list_id: string
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let userId = ""
    let good: {
      link_id: string
      product_id: string
      handle: string
      variants: string[]
    }
    let storeA: Store
    let storeB: Store
    const keys: Record<string, string> = {}
    const server = new SupplierTestServer()
    const ok = { validateStatus: () => true }

    const get = (p: string, h = admin) => api.get(p, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(p, b, { ...ok, ...h })
    const lifecycle = () => container.resolve(LIFECYCLE_MODULE) as any
    const profiles = () => container.resolve(STORE_LAUNCH_MODULE) as any
    const state = (): Promise<number | null> =>
      lifecycle().currentState(good.link_id)

    async function sync(kind: string) {
      for (let retry = 0; retry < 300; retry++) {
        const r = await post(`/admin/ac/suppliers/${SUPPLIER_ID}/sync`, {
          kind,
        })
        if (r.status === 409) {
          await new Promise((resolve) => setTimeout(resolve, 50))
          continue
        }
        for (let i = 0; i < 600; i++) {
          const { data } = await get(
            `/admin/ac/suppliers/runs/${r.data.run.id}`
          )
          if (data.run.status !== "running") {
            expect([kind, data.run.status]).toEqual([kind, "succeeded"])
            return
          }
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
      }
      throw new Error(`${kind} did not finish`)
    }

    const catalogueHash = async () =>
      (
        await get(
          `/admin/ac/validation/links/${good.link_id}?store_id=${storeA.id}`
        )
      ).data.catalogue.hash

    async function enterCosts() {
      for (const market of ["nl", "de"]) {
        for (const [kind, value] of Object.entries(FEES))
          expect(
            (
              await post("/admin/ac/validation/cost-inputs", {
                market,
                kind,
                value,
              })
            ).status
          ).toBe(201)
        expect(
          (
            await post(
              `/admin/ac/validation/links/${good.link_id}/cost-inputs`,
              { market, kind: "shipping_cost_minor", value: "495" }
            )
          ).status
        ).toBe(201)
      }
      const hash = await catalogueHash()
      for (const kind of ["safety", "legal", "ip", "claims"])
        expect(
          (
            await post(
              `/admin/ac/validation/links/${good.link_id}/attestations`,
              {
                kind,
                decision: "confirmed",
                reason_code: "evidence_reviewed",
                catalogue_hash: hash,
              }
            )
          ).status
        ).toBe(201)
    }

    async function validate(store: Store) {
      const r = await post("/admin/ac/validation/runs", {
        link_id: good.link_id,
        store_id: store.id,
      })
      expect(r.status).toBe(201)
      return r.data
    }

    /** Package id to its store, for the store scope of publish (AG-015-08e). */
    const packageStore = new Map<string, string>()

    async function buildPackage(store: Store) {
      const r = await post("/admin/ac/launch/packages", {
        link_id: good.link_id,
        store_id: store.id,
      })
      expect([r.status, r.data.code]).toEqual([201, undefined])
      packageStore.set(r.data.package.id, r.data.package.store_id)
      return r.data.package
    }

    async function approve(
      pkg: { id: string; store_id: string },
      subject_type: "launch" | "publication",
      extra: Record<string, unknown> = {}
    ): Promise<string> {
      // B183-08 (lead DEC): an agent (API key) requests, the owner approves
      // in one step; the owner's own request needs the confirm route.
      const r = await post(
        `/admin/ac/launch/packages/${pkg.id}/approvals`,
        {
          subject_type,
          store_id: pkg.store_id,
          ...extra,
        },
        apiKey
      )
      expect(r.status).toBe(201)
      const d = await post(
        `/admin/ac/approvals/${r.data.approval.id}/decision`,
        {
          decision: "approved",
        }
      )
      expect(d.status).toBe(200)
      return r.data.approval.id
    }

    /**
     * Packages a launch in one store and has both approvals decided, then
     * accepts the launch approval. Validation runs only in state 4 or 5, so
     * callers validate every store first.
     */
    async function launch(store: Store, accept = true) {
      const pkg = await buildPackage(store)
      const launchApproval = await approve(pkg, "launch")
      if (accept) {
        const accepted = await post(
          `/admin/ac/launch/packages/${pkg.id}/accept`,
          { approval_id: launchApproval, store_id: pkg.store_id }
        )
        expect([accepted.status, accepted.data.code]).toEqual([200, undefined])
      }
      return {
        pkg,
        launchApproval,
        publication: await approve(pkg, "publication"),
      }
    }

    const publishVia = (
      package_id: string,
      approval_id: string,
      h = admin,
      store_id = packageStore.get(package_id)
    ) =>
      post("/admin/ac/launch/publish", { package_id, approval_id, store_id }, h)

    /** What a shopper of the store sees: null when the product is not shown. */
    async function shopperPrice(store: Store, country: "nl" | "de") {
      const r = await api.get(
        `/store/products?handle=${good.handle}&region_id=${seed.region_ids[country]}&country_code=${country}`,
        { ...ok, headers: { "x-publishable-api-key": keys[store.id] } }
      )
      expect(r.status).toBe(200)
      const p = r.data.products[0]
      return p ? p.variants[0].calculated_price.calculated_amount : null
    }

    async function product() {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["id", "status", "sales_channels.id"],
        filters: { id: good.product_id },
      })
      const p = data[0] as any
      return {
        status: p.status as string,
        channels: (p.sales_channels ?? []).map((c: any) => c.id).sort(),
      }
    }

    /** Store prices in a list, in minor units, by variant. */
    async function listPrices(store: Store): Promise<Record<string, number>> {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "variant",
        fields: ["id", "price_set.id"],
        filters: { id: good.variants },
      })
      const bySet = new Map(
        (data as any[]).map((v) => [v.price_set?.id, v.id] as const)
      )
      const rows = await container
        .resolve(Modules.PRICING)
        .listPrices(
          { price_list_id: [store.price_list_id] } as any,
          { relations: ["price_set"], take: null } as any
        )
      const out: Record<string, number> = {}
      for (const p of rows as any[]) {
        const variant = bySet.get(p.price_set_id ?? p.price_set?.id)
        if (variant) out[variant] = Math.round(Number(p.amount) * 100)
      }
      return out
    }

    const setStorePrice = (store: Store, amount: number) =>
      storeSetup(container).setStorePrices(
        store.id,
        good.variants.map((variant_id) => ({
          variant_id,
          amount,
          currency: "eur",
        }))
      )

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      await createProductCategoriesWorkflow(container).run({
        input: {
          product_categories: [
            { name: "Test", handle: "test-category", is_active: true },
          ],
        },
      })
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "store-launch-routes@example.test" })
      userId = user.id
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: user.id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: user.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "store launch test agent key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }

      await server.start()
      server.requireHeader = { name: "X-Api-Key", value: "fixture-only-secret" }
      server.products = acmeCatalogue(1).map((p, i) => ({
        ...p,
        updated_at: new Date(Date.now() - 60_000).toISOString(),
        description_de: `Synthetisches Testprodukt Nummer ${i + 1}, ein stabiler Becher aus Keramik für den Alltag.`,
        description_nl: `Synthetisch testproduct nummer ${i + 1}, een stevige mok van keramiek voor dagelijks gebruik.`,
        variants: p.variants.map((v, j) => ({
          ...v,
          ...(j === 0 ? { ean: "4006381333931" } : {}),
        })),
      }))
      const {
        status: _s,
        health: _h,
        last_attempted_sync_at: _a,
        last_successful_sync_at: _l,
        ...config
      } = acmeTestSupplier(server.baseUrl, { categories: ["test-category"] })
      void [_s, _h, _a, _l]
      const registry = container.resolve(SUPPLIER_MODULE) as any
      await registry.createSupplier({
        ...config,
        id: SUPPLIER_ID,
        auth: { ...config.auth, secret_ref: "SUPPLIER_ACME_LAUNCH__API_KEY" },
        mapping: {
          ...config.mapping,
          fields: {
            ...config.mapping.fields,
            "description.nl-NL": "description_nl",
          },
        },
      })
      await registry.setStatus(SUPPLIER_ID, "active")
      for (const kind of ["full_import", "stock_only", "price_only"])
        await sync(kind)

      const links = await (
        container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
      ).findProductLinks(SUPPLIER_ID, ["ACME-P1"])
      const l = links.get("ACME-P1")
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data: products } = await query.graph({
        entity: "product",
        fields: ["id", "handle"],
        filters: { id: l.product_id },
      })
      good = {
        link_id: l.id,
        product_id: l.product_id,
        handle: (products[0] as any).handle,
        variants: l.variants.map((v: any) => v.variant_id),
      }

      await translateOptionTitles(container, [good.product_id])
      for (const id of good.variants)
        await updateProductVariantsWorkflow(container).run({
          input: {
            product_variants: [
              {
                id,
                prices: [{ currency_code: "eur", amount: 39.95 }],
                weight: 350,
                length: 120,
                width: 90,
                height: 100,
              },
            ],
          },
        })

      // Two stores through the admin routes (section 7.2).
      const stores: Store[] = []
      for (const [name, market, locales] of [
        ["Launch store A", "nl", ["nl-NL"]],
        ["Launch store B", "de", ["de-DE"]],
      ] as const) {
        const r = await post("/admin/ac/stores", {
          name,
          market,
          locales,
          storefront_url: `https://${market}.launch.example.test`,
          stock_location_id: seed.stock_location_id,
        })
        expect(r.status).toBe(201)
        expect(r.data.store).toMatchObject({
          publication_enabled: false,
          restart_required: true,
        })
        stores.push(r.data.store)
      }
      ;[storeA, storeB] = stores
      for (const [store, amount] of [
        [storeA, PRICE_A],
        [storeB, PRICE_B],
      ] as const) {
        const r = await post(`/admin/ac/stores/${store.id}/prices`, {
          prices: good.variants.map((variant_id) => ({
            variant_id,
            amount,
            currency: "eur",
          })),
        })
        expect(r.status).toBe(200)
        // Both processes restarted (not a route, section 7.2).
        await profiles().markRestarted(store.id)
        const s = await post(`/admin/ac/stores/${store.id}/switch`, {
          publication_enabled: true,
        })
        expect(s.data.store).toMatchObject({
          publication_enabled: true,
          restart_required: false,
        })
        const k = await container
          .resolve(Modules.API_KEY)
          .retrieveApiKey(store.publishable_key_id)
        keys[store.id] = k.token
      }
      await updateProductsWorkflow(container).run({
        input: {
          selector: { id: good.product_id },
          update: {
            thumbnail: "/demo/mug.svg",
            images: [
              {
                url: "/demo/mug.svg",
                metadata: { alt: "Witte keramische mok" },
              },
            ],
          },
        },
      })

      await lifecycleBackfill({ container, args: [] } as any)
      await researchGenerate({ container, args: [] } as any)
      await researchScore({ container, args: [] } as any)
      expect(await state()).toBe(4)
      process.env.CATALOGUE_IMAGE_HOSTS = ""
      await enterCosts()
    })
    afterAll(() => server.stop())

    it("answers 401 without admin auth and keeps API keys off every person-only route", async () => {
      for (const path of [
        "/admin/ac/stores",
        "/admin/ac/launch/packages",
        "/admin/ac/launch/events",
      ])
        expect((await api.get(path, ok)).status).toBe(401)

      for (const body of [
        { publication_enabled: false },
        { measurement_cart_counts_enabled: true },
      ]) {
        const r = await post(
          `/admin/ac/stores/${storeA.id}/switch`,
          body,
          apiKey
        )
        expect([r.status, r.data.code]).toEqual([403, "forbidden"])
      }
      // Store prices are a person's act too (review S-06).
      const keyPrice = await post(
        `/admin/ac/stores/${storeA.id}/prices`,
        {
          prices: [
            { variant_id: good.variants[0], amount: 100, currency: "eur" },
          ],
        },
        apiKey
      )
      expect([keyPrice.status, keyPrice.data.code]).toEqual([403, "forbidden"])
      expect(Object.values(await listPrices(storeA))).toEqual(
        good.variants.map(() => PRICE_A)
      )
      for (const [path, body] of [
        ["publish", { package_id: "lpkg_x", approval_id: "appr_x" }],
        ["unpublish", { link_id: good.link_id, store_id: storeA.id }],
        ["rollback", { event_id: "pubevt_x" }],
      ] as const) {
        const r = await post(`/admin/ac/launch/${path}`, body, apiKey)
        expect([path, r.status]).toEqual([path, 403])
      }
      // A key may read and request, but nothing above changed.
      const stores = await get("/admin/ac/stores", apiKey)
      expect(stores.status).toBe(200)
      expect(
        stores.data.stores.map((s: any) => [
          s.id,
          s.publication_enabled,
          s.measurement_cart_counts_enabled,
        ])
      ).toEqual([
        [storeA.id, true, false],
        [storeB.id, true, false],
      ])
      // S-05: the switch recorded the signed-in user and a time; the failed
      // key attempts above changed neither.
      const rec = await profiles().getStore(storeA.id)
      expect(rec.publication_enabled_by).toMatch(/^user_/)
      expect(Date.parse(rec.publication_enabled_at)).not.toBeNaN()
      const off = await post(`/admin/ac/stores/${storeA.id}/switch`, {
        publication_enabled: false,
      })
      expect(off.data.store.publication_enabled).toBe(false)
      expect(off.data.store.publication_enabled_by).toBe(
        rec.publication_enabled_by
      )
      const on = await post(`/admin/ac/stores/${storeA.id}/switch`, {
        publication_enabled: true,
      })
      expect(on.data.store.publication_enabled).toBe(true)
      // The measurement switch for a signed-in user (PROMPT-008, D-033).
      const m = await post(`/admin/ac/stores/${storeA.id}/switch`, {
        measurement_cart_counts_enabled: true,
      })
      expect(m.data.store.measurement_cart_counts_enabled).toBe(true)
    })

    it("rejects invalid bodies with 400 and unknown IDs with 404", async () => {
      const bad: [string, unknown][] = [
        [
          "/admin/ac/stores",
          {
            name: "x",
            market: "fr",
            locales: ["nl-NL"],
            storefront_url: "https://x.test",
          },
        ],
        [`/admin/ac/stores/${storeA.id}/switch`, {}],
        [
          `/admin/ac/stores/${storeA.id}/switch`,
          { publication_enabled: "yes" },
        ],
        [
          `/admin/ac/stores/${storeA.id}/prices`,
          {
            prices: [
              { variant_id: good.variants[0], amount: 0, currency: "eur" },
            ],
          },
        ],
        [
          `/admin/ac/stores/${storeA.id}/prices`,
          {
            prices: [
              { variant_id: good.variants[0], amount: 100, currency: "usd" },
            ],
          },
        ],
        // Region-less rows only (section 7.2, review S-06).
        [
          `/admin/ac/stores/${storeA.id}/prices`,
          {
            prices: [
              {
                variant_id: good.variants[0],
                amount: 100,
                currency: "eur",
                region_id: seed.region_ids.nl,
              },
            ],
          },
        ],
        [
          "/admin/ac/launch/packages",
          { link_id: good.link_id, store_id: storeA.id, extra: 1 },
        ],
        ["/admin/ac/launch/publish", { package_id: "lpkg_x" }],
        [
          "/admin/ac/launch/unpublish",
          { link_id: "bad id", store_id: storeA.id },
        ],
      ]
      for (const [path, body] of bad) {
        const r = await post(path, body)
        expect([path, r.status, r.data.code]).toEqual([
          path,
          400,
          "invalid_request",
        ])
      }
      expect((await get("/admin/ac/stores/acstore_missing")).status).toBe(404)
      expect(
        (
          await get(
            `/admin/ac/launch/packages/lpkg_missing?store_id=${storeA.id}`
          )
        ).status
      ).toBe(404)
      expect(
        (
          await get(
            `/admin/ac/launch/events/pubevt_missing?store_id=${storeA.id}`
          )
        ).status
      ).toBe(404)
      const setup = await get(`/admin/ac/stores/${storeA.id}/setup-check`)
      expect(setup.data).toEqual({
        store_id: storeA.id,
        ok: true,
        problems: [],
      })
    })

    it("publishes in A, then B, unpublishes per store, and moves 6 → 7 → 6", async () => {
      // An imported product left in the demo channel (AC 3).
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: seed.sales_channel_id, add: [good.product_id] },
      })
      expect(await shopperPrice(storeA, "nl")).toBeNull()

      await validate(storeA)
      await validate(storeB)
      expect(await state()).toBe(5)
      const a = await launch(storeA)
      expect(await state()).toBe(6)
      // No store price is written by a launch, and nothing is shown yet.
      expect(await product()).toMatchObject({ status: "draft" })

      // Contract 12 (AG-015-08e): publish needs the store scope, and another
      // store's package reads as unknown; neither uses the approval.
      const unscoped = await post("/admin/ac/launch/publish", {
        package_id: a.pkg.id,
        approval_id: a.publication,
      })
      expect([unscoped.status, unscoped.data.code]).toEqual([
        400,
        "store_required",
      ])
      const cross = await publishVia(a.pkg.id, a.publication, admin, storeB.id)
      expect(cross.status).toBe(404)
      // Content gate (AG-007-22): no alt text and no weight refuses the
      // publication with reason codes and leaves the approval unused.
      const setFacts = (alt: string | null, weight: number | null) =>
        Promise.all([
          updateProductsWorkflow(container).run({
            input: {
              selector: { id: good.product_id },
              update: {
                images: [
                  {
                    url: "/demo/mug.svg",
                    metadata: alt === null ? {} : { alt },
                  },
                ],
              },
            },
          }),
          ...good.variants.map((id) =>
            updateProductVariantsWorkflow(container).run({
              input: {
                product_variants: [{ id, weight: weight as any }],
              },
            })
          ),
        ])
      await setFacts(null, null)
      const gated = await publishVia(a.pkg.id, a.publication)
      expect([gated.status, gated.data.code]).toEqual([
        409,
        "content_gate_failed",
      ])
      expect(gated.data.reasons.map((r: { code: string }) => r.code)).toEqual(
        expect.arrayContaining(["image_alt_missing", "weight_missing"])
      )
      expect(await product()).toMatchObject({ status: "draft" })
      await setFacts("Witte keramische mok", 350)

      const pa = await publishVia(a.pkg.id, a.publication)
      expect([pa.status, pa.data.code]).toEqual([201, undefined])
      expect(pa.data.event).toMatchObject({
        kind: "publish",
        status: "applied",
        store_id: storeA.id,
        approval_id: a.publication,
        actor_type: "admin",
        actor_id: userId,
        before: { product_status: "draft", store: { linked: false } },
        after: { product_status: "published", store: { linked: true } },
      })
      expect(pa.data.removed_channel_ids).toEqual([seed.sales_channel_id])
      expect(pa.data.transition).toEqual({ from: 6, to: 7 })
      expect(await state()).toBe(7)
      expect(await product()).toEqual({
        status: "published",
        channels: [storeA.sales_channel_id],
      })
      expect(await shopperPrice(storeA, "nl")).toBe(PRICE_A / 100)
      expect(await shopperPrice(storeB, "de")).toBeNull()

      // A second publish with the same approval is refused (AC 4).
      const again = await publishVia(a.pkg.id, a.publication)
      expect([again.status, again.data.code]).toEqual([
        409,
        "approval_already_consumed",
      ])

      const b = await launch(storeB)
      const pb = await publishVia(b.pkg.id, b.publication)
      expect([pb.status, pb.data.code]).toEqual([201, undefined])
      expect(pb.data.transition).toBeNull()
      expect(pb.data.removed_channel_ids).toEqual([])
      expect((await product()).channels).toEqual(
        [storeA.sales_channel_id, storeB.sales_channel_id].sort()
      )
      expect(await shopperPrice(storeB, "de")).toBe(PRICE_B / 100)
      expect(await shopperPrice(storeA, "nl")).toBe(PRICE_A / 100)

      const ua = await post("/admin/ac/launch/unpublish", {
        link_id: good.link_id,
        store_id: storeA.id,
      })
      expect([ua.status, ua.data.event?.status]).toEqual([201, "applied"])
      expect(ua.data.transition).toBeNull()
      expect(await shopperPrice(storeA, "nl")).toBeNull()
      expect(await shopperPrice(storeB, "de")).toBe(PRICE_B / 100)
      expect(await product()).toEqual({
        status: "published",
        channels: [storeB.sales_channel_id],
      })
      // Store A's prices stay in its list; only the link went.
      expect(Object.values(await listPrices(storeA))).toEqual(
        good.variants.map(() => PRICE_A)
      )
      const twice = await post("/admin/ac/launch/unpublish", {
        link_id: good.link_id,
        store_id: storeA.id,
      })
      expect([twice.status, twice.data.code]).toEqual([409, "not_published"])

      const ub = await post("/admin/ac/launch/unpublish", {
        link_id: good.link_id,
        store_id: storeB.id,
      })
      expect(ub.data.transition).toEqual({ from: 7, to: 6 })
      expect(await state()).toBe(6)
      expect(await product()).toEqual({ status: "draft", channels: [] })

      const events = await get(
        `/admin/ac/launch/events?product_id=${good.product_id}`
      )
      expect(
        events.data.events.map((e: any) => [e.kind, e.store_id, e.status])
      ).toEqual([
        ["unpublish", storeB.id, "applied"],
        ["unpublish", storeA.id, "applied"],
        ["publish", storeB.id, "applied"],
        ["publish", storeA.id, "applied"],
      ])
    })

    it("refuses a package without a store price, or when the store is not ready", async () => {
      // A third store with no price for the product: never sold at the general price.
      const c = await post("/admin/ac/stores", {
        name: "Launch store C",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "https://c.launch.example.test",
        stock_location_id: seed.stock_location_id,
      })
      await profiles().markRestarted(c.data.store.id)
      await post(`/admin/ac/stores/${c.data.store.id}/switch`, {
        publication_enabled: true,
      })
      await validate(storeA)
      const r = await post("/admin/ac/launch/packages", {
        link_id: good.link_id,
        store_id: c.data.store.id,
      })
      expect([r.status, r.data.code]).toEqual([409, "not_ready"])
      expect(
        r.data.readiness.find(
          (x: any) => x.check_id === "store_prices_complete"
        )
      ).toMatchObject({ status: "not_ready", reason: "store_price_missing" })
      expect(r.data.eligible).toBe(false)

      // Switch off: the package is not ready either, and nothing is stored.
      await post(`/admin/ac/stores/${storeA.id}/switch`, {
        publication_enabled: false,
      })
      const off = await post("/admin/ac/launch/packages", {
        link_id: good.link_id,
        store_id: storeA.id,
      })
      expect([off.status, off.data.code]).toEqual([409, "not_ready"])
      expect(
        off.data.readiness.find(
          (x: any) => x.check_id === "publication_enabled"
        )
      ).toMatchObject({ status: "not_ready", reason: "publication_disabled" })
      expect((await get("/admin/ac/launch/packages")).data.count).toBe(0)
    })

    it("refuses publication without a valid approval for this product, store and evidence", async () => {
      await validate(storeA)
      await validate(storeB)
      const a = await launch(storeA)
      const b = await launch(storeB, false)
      const refuse = async (
        package_id: string,
        approval_id: string,
        code: string,
        status = 409
      ) => {
        const r = await publishVia(package_id, approval_id)
        expect([code, r.status, r.data.code]).toEqual([code, status, code])
      }
      await refuse(a.pkg.id, "appr_missing", "approval_not_found", 404)
      // B's publication approval names the same product but store B.
      await refuse(a.pkg.id, b.publication, "approval_store_mismatch")
      // A launch approval is not a publication approval.
      await refuse(a.pkg.id, a.launchApproval, "approval_subject_mismatch")
      // Requested but not decided.
      const pending = await post(
        `/admin/ac/launch/packages/${a.pkg.id}/approvals`,
        { subject_type: "publication", store_id: a.pkg.store_id }
      )
      await refuse(a.pkg.id, pending.data.approval.id, "approval_not_decided")
      // B183-08: the owner's own request is not approved in one click, and
      // the confirm route wants the password again first.
      const own = await post(
        `/admin/ac/approvals/${pending.data.approval.id}/decision`,
        { decision: "approved" }
      )
      expect([own.status, own.data.code]).toEqual([
        409,
        "owner_request_needs_confirm",
      ])
      const noPw = await post(
        `/admin/ac/approvals/${pending.data.approval.id}/confirm`,
        { phrase: "APPROVE PUBLICATION" }
      )
      expect([noPw.status, noPw.data.code]).toEqual([401, "step_up_required"])
      const viaKey = await post(
        `/admin/ac/approvals/${pending.data.approval.id}/confirm`,
        { phrase: "APPROVE PUBLICATION", password: "x" },
        apiKey
      )
      expect(viaKey.status).toBe(403)
      // Expired.
      const short = await approve(a.pkg, "publication", {
        expires_at: new Date(Date.now() + 3000).toISOString(),
      })
      await new Promise((resolve) => setTimeout(resolve, 3500))
      await refuse(a.pkg.id, short, "approval_expired")

      // The store switch, a due restart and an API key.
      await post(`/admin/ac/stores/${storeA.id}/switch`, {
        publication_enabled: false,
      })
      await refuse(a.pkg.id, a.publication, "publication_disabled")
      await post(`/admin/ac/stores/${storeA.id}/switch`, {
        publication_enabled: true,
      })
      await profiles().markRestartRequired(storeA.id)
      await refuse(a.pkg.id, a.publication, "restart_required")
      await profiles().markRestarted(storeA.id)
      const key = await publishVia(a.pkg.id, a.publication, apiKey)
      expect(key.status).toBe(403)

      // A store price edit after the approval expires the store's
      // validation, so the approved evidence cannot be shown again.
      await setStorePrice(storeA, PRICE_A + 100)
      await refuse(a.pkg.id, a.publication, "not_ready")

      // Nothing was published, and the refused approvals stay unused.
      expect(await product()).toMatchObject({ status: "draft", channels: [] })
      const events = await get("/admin/ac/launch/events")
      expect(events.data.count).toBe(0)
      expect(
        (await lifecycle().getApproval(a.publication)).consumed_at
      ).toBeNull()
      expect(await state()).toBe(6)
    })

    it("refuses publication before the launch is approved, and a launch on changed evidence", async () => {
      await validate(storeA)
      const a = await launch(storeA, false)
      const r = await publishVia(a.pkg.id, a.publication)
      expect([r.status, r.data.code]).toEqual([409, "launch_not_approved"])
      expect(await state()).toBe(5)

      // The price changes and validation passes again with it: the package
      // and its approvals are for the old price.
      await setStorePrice(storeA, PRICE_A + 100)
      await validate(storeA)
      const accept = await post(
        `/admin/ac/launch/packages/${a.pkg.id}/accept`,
        {
          approval_id: a.launchApproval,
          store_id: a.pkg.store_id,
        }
      )
      expect([accept.status, accept.data.code]).toEqual([
        409,
        "package_outdated",
      ])
      expect(await state()).toBe(5)
      // A new package for the new price can be launched.
      const fresh = await launch(storeA)
      expect(fresh.pkg.evidence_hash).not.toBe(a.pkg.evidence_hash)
      expect(fresh.pkg.prices[0]).toMatchObject({
        amount: String(PRICE_A + 100),
      })
      expect(await state()).toBe(6)
    })

    it("answers 423 while the product is locked, and undoes a failed publication", async () => {
      await validate(storeA)
      const a = await launch(storeA)
      const lock = medusaLock(container)
      await lock.acquire(
        publicationLockKey(good.product_id),
        "other-process",
        60
      )
      const busy = await publishVia(a.pkg.id, a.publication)
      expect([busy.status, busy.data.code]).toEqual([423, "publication_busy"])
      await lock.release(publicationLockKey(good.product_id), "other-process")

      // Medusa refuses the status step once: the link is undone.
      const real = containerLaunchDeps(container)
      let failures = 0
      const failing: LaunchDeps = {
        ...real,
        catalogue: {
          ...real.catalogue,
          setStatus: async (id, status) => {
            if (failures++ === 0) throw new Error("medusa unavailable")
            return real.catalogue.setStatus(id, status)
          },
        },
      }
      await expect(
        publish(
          failing,
          { package_id: a.pkg.id, approval_id: a.publication },
          { actor_type: "admin", actor_id: userId }
        )
      ).rejects.toMatchObject({ code: "publication_failed", status: 409 })
      const [event] = (await real.stores.listPublicationEvents({})).events
      expect(event).toMatchObject({
        kind: "publish",
        status: "failed",
        after: { product_status: "draft", store: { linked: false } },
      })
      expect(await product()).toEqual({ status: "draft", channels: [] })
      expect(await state()).toBe(6)
      // The approval was used by the failed attempt; a new one is needed.
      const again = await publishVia(a.pkg.id, a.publication)
      expect(again.data.code).toBe("approval_already_consumed")
      const fresh = await approve(a.pkg, "publication")
      expect((await publishVia(a.pkg.id, fresh)).status).toBe(201)
    })

    it("never puts a product back online when an unpublish fails, and repairs a missed lifecycle move", async () => {
      await validate(storeA)
      const a = await launch(storeA)
      const real = containerLaunchDeps(container)
      const later = (): LaunchDeps => ({
        ...containerLaunchDeps(container),
        now: () => new Date(Date.now() + 6 * 60 * 1000),
      })
      const actor = { actor_type: "admin" as const, actor_id: userId }

      // The 6 → 7 move fails once after the publication was applied.
      let refusals = 0
      const flaky: LaunchDeps = {
        ...real,
        // A service instance keeps its methods on the prototype.
        lifecycle: Object.assign(Object.create(real.lifecycle), {
          recordTransition: async (input: any) => {
            if (refusals++ === 0) throw new Error("database busy")
            return real.lifecycle.recordTransition(input)
          },
        }),
      }
      const pa = await publish(
        flaky,
        { package_id: a.pkg.id, approval_id: a.publication },
        actor
      )
      expect(pa.event.status).toBe("applied")
      expect(pa.transition).toBeNull()
      expect(await state()).toBe(6)
      expect(await recoverPublications(real)).toMatchObject({ checked: 0 })
      expect(await state()).toBe(7)

      // Medusa refuses the status step of the unpublish once.
      let failures = 0
      const failing: LaunchDeps = {
        ...real,
        catalogue: {
          ...real.catalogue,
          setStatus: async (id, status) => {
            if (failures++ === 0) throw new Error("medusa unavailable")
            return real.catalogue.setStatus(id, status)
          },
        },
      }
      await expect(
        unpublish(
          failing,
          { link_id: good.link_id, store_id: storeA.id },
          actor
        )
      ).rejects.toMatchObject({ code: "publication_incomplete", status: 409 })
      // Still unlinked: never linked again without an approval.
      expect((await product()).channels).toEqual([])
      expect(await shopperPrice(storeA, "nl")).toBeNull()
      const [pending] = (
        await real.stores.listPublicationEvents({ status: "pending" })
      ).events
      expect(pending).toMatchObject({ kind: "unpublish", store_id: storeA.id })

      // The recovery job finishes it forward.
      expect(await recoverPublications(later())).toMatchObject({
        checked: 1,
        applied: 1,
      })
      expect(await product()).toEqual({ status: "draft", channels: [] })
      expect(await state()).toBe(6)
    })

    it("finishes or undoes a publication that stopped after any step (recovery job)", async () => {
      await validate(storeA)
      const a = await launch(storeA)
      const real = containerLaunchDeps(container)
      const later = (): LaunchDeps => ({
        ...containerLaunchDeps(container),
        now: () => new Date(Date.now() + 6 * 60 * 1000),
      })

      class Crash extends Error {}
      /** Deps of a process that dies after `writes` Medusa writes, or at consumption. */
      function dying(at: number | "consume"): LaunchDeps {
        let writes = 0
        let dead = false
        const guard =
          <A extends unknown[], R>(
            fn: (...a: A) => Promise<R>,
            write = false
          ) =>
          async (...args: A): Promise<R> => {
            if (dead) throw new Crash("process stopped")
            const r = await fn(...args)
            if (write && ++writes === at) {
              dead = true
              throw new Crash("process stopped")
            }
            return r
          }
        const c = real.catalogue
        return {
          ...real,
          catalogue: {
            product: guard(c.product.bind(c)),
            contentFacts: guard(c.contentFacts.bind(c)),
            setStorePrices: guard(c.setStorePrices.bind(c), true),
            removeStorePrices: guard(c.removeStorePrices.bind(c), true),
            link: guard(c.link.bind(c), true),
            unlink: guard(c.unlink.bind(c), true),
            setStatus: guard(c.setStatus.bind(c), true),
          },
          stores: {
            ...real.stores,
            insertPublicationEvent: real.stores.insertPublicationEvent.bind(
              real.stores
            ),
            getPublicationEvent: guard(
              real.stores.getPublicationEvent.bind(real.stores)
            ),
            finishPublicationEvent: guard(
              real.stores.finishPublicationEvent.bind(real.stores)
            ),
            latestAppliedEvents: real.stores.latestAppliedEvents.bind(
              real.stores
            ),
            listStores: real.stores.listStores.bind(real.stores),
            getStore: real.stores.getStore.bind(real.stores),
            getLaunchPackage: real.stores.getLaunchPackage.bind(real.stores),
          } as any,
          lifecycle: {
            ...real.lifecycle,
            currentState: real.lifecycle.currentState.bind(real.lifecycle),
            recordTransition: real.lifecycle.recordTransition.bind(
              real.lifecycle
            ),
            getApproval: real.lifecycle.getApproval.bind(real.lifecycle),
            isApprovalValid: real.lifecycle.isApprovalValid.bind(
              real.lifecycle
            ),
            listApprovals: real.lifecycle.listApprovals.bind(real.lifecycle),
            requestApproval: real.lifecycle.requestApproval.bind(
              real.lifecycle
            ),
            consumeApproval: (async (...args: any[]) => {
              const r = await (real.lifecycle.consumeApproval as any)(...args)
              if (at === "consume") {
                dead = true
                throw new Crash("process stopped")
              }
              return r
            }) as any,
          } as any,
        }
      }

      const actor = { actor_type: "admin" as const, actor_id: userId }
      let approval = a.publication
      // Writes of a publish in A: demo-channel unlink, link to A, status.
      for (const at of ["consume", 1, 2, 3] as const) {
        await linkProductsToSalesChannelWorkflow(container).run({
          input: { id: seed.sales_channel_id, add: [good.product_id] },
        })
        await expect(
          publish(
            dying(at),
            { package_id: a.pkg.id, approval_id: approval },
            actor
          )
        ).rejects.toThrow()
        const [pending] = (
          await real.stores.listPublicationEvents({ status: "pending" })
        ).events
        expect([at, pending?.approval_id]).toEqual([at, approval])

        // Younger than 5 minutes: left alone.
        expect(await recoverPublications(real)).toMatchObject({ checked: 0 })
        const counts = await recoverPublications(later())
        expect([at, counts]).toEqual([
          at,
          { checked: 1, applied: 1, failed: 0, skipped: 0 },
        ])
        const done = await real.stores.getPublicationEvent(pending.id)
        expect([at, done?.status, done?.after?.store.linked]).toEqual([
          at,
          "applied",
          true,
        ])
        expect(await product()).toEqual({
          status: "published",
          channels: [storeA.sales_channel_id],
        })
        expect(await state()).toBe(7)
        // A second publish with the consumed approval is refused.
        const again = await publishVia(a.pkg.id, approval)
        expect(again.data.code).toBe("approval_already_consumed")

        const u = await post("/admin/ac/launch/unpublish", {
          link_id: good.link_id,
          store_id: storeA.id,
        })
        expect(u.status).toBe(201)
        approval = await approve(a.pkg, "publication")
      }

      // Stopped before consumption: nothing changed and the event fails.
      const crashBefore = dying(1)
      const beforeConsume: LaunchDeps = {
        ...crashBefore,
        lifecycle: {
          ...crashBefore.lifecycle,
          consumeApproval: (async () => {
            throw new Crash("process stopped")
          }) as any,
        },
        stores: {
          ...crashBefore.stores,
          finishPublicationEvent: (async () => {
            throw new Crash("process stopped")
          }) as any,
        },
      }
      await expect(
        publish(
          beforeConsume,
          { package_id: a.pkg.id, approval_id: approval },
          actor
        )
      ).rejects.toBeInstanceOf(Crash)
      expect(await recoverPublications(later())).toMatchObject({
        checked: 1,
        failed: 1,
      })
      expect((await lifecycle().getApproval(approval)).consumed_at).toBeNull()
      expect(await product()).toMatchObject({ status: "draft", channels: [] })
      // Unconsumed, but bound to the failed event: it cannot be used again.
      const reused = await publishVia(a.pkg.id, approval)
      expect([reused.status, reused.data.code]).toEqual([
        409,
        "approval_already_used",
      ])

      // Stopped after linking, and the store switch went off meanwhile: undone.
      await expect(
        publish(
          dying(1),
          {
            package_id: a.pkg.id,
            approval_id: (approval = await approve(a.pkg, "publication")),
          },
          actor
        )
      ).rejects.toThrow()
      expect((await product()).channels).toEqual([storeA.sales_channel_id])
      await post(`/admin/ac/stores/${storeA.id}/switch`, {
        publication_enabled: false,
      })
      expect(await recoverPublications(later())).toMatchObject({
        checked: 1,
        failed: 1,
      })
      expect(await product()).toEqual({ status: "draft", channels: [] })
      expect(await state()).toBe(6)
      expect(
        (await real.stores.listPublicationEvents({ status: "pending" })).count
      ).toBe(0)
    })

    it("writes store prices only under the product's publication lock (review S-02)", async () => {
      const write = (amount: number) =>
        post(`/admin/ac/stores/${storeA.id}/prices`, {
          prices: good.variants.map((variant_id) => ({
            variant_id,
            amount,
            currency: "eur",
          })),
        })
      // Another process (a publication) holds the product: no write.
      const lock = medusaLock(container)
      const key = publicationLockKey(good.product_id)
      await lock.acquire(key, "other-process", 60)
      const busy = await write(PRICE_A + 200)
      expect([busy.status, busy.data.code]).toEqual([423, "publication_busy"])
      expect(Object.values(await listPrices(storeA))).toEqual(
        good.variants.map(() => PRICE_A)
      )
      // That process links the product to store A before it lets go: the
      // write sees the link and refuses.
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: storeA.sales_channel_id, add: [good.product_id] },
      })
      await lock.release(key, "other-process")
      const linked = await write(PRICE_A + 200)
      expect([linked.status, linked.data.code]).toEqual([
        409,
        "price_approval_required",
      ])
      expect(Object.values(await listPrices(storeA))).toEqual(
        good.variants.map(() => PRICE_A)
      )
      // Unlinked again, a signed-in user's write goes through and the
      // route releases the lock.
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: storeA.sales_channel_id, remove: [good.product_id] },
      })
      expect((await write(PRICE_A + 200)).status).toBe(200)
      expect(Object.values(await listPrices(storeA))).toEqual(
        good.variants.map(() => PRICE_A + 200)
      )
      await lock.acquire(key, "other-process", 60)
      await lock.release(key, "other-process")
    })

    // ----- governance pauses (AG-015-09, commerce-operations.md 6.5) -----
    const pause = (scope: string, target?: string) =>
      post("/admin/ac/governance/pauses", {
        scope,
        ...(target ? { target } : {}),
        reason: "incident",
      })
    const lift = (scope: string, target?: string) =>
      post("/admin/ac/governance/pauses/lift", {
        scope,
        ...(target ? { target } : {}),
        reason: "resolved",
      })
    /** Longer than the governance pause cache (pause_cache_ms, 1 s). */
    const pauseCache = () => new Promise((r) => setTimeout(r, 1100))
    const writePrices = (store: Store, amount: number) =>
      post(`/admin/ac/stores/${store.id}/prices`, {
        prices: good.variants.map((variant_id) => ({
          variant_id,
          amount,
          currency: "eur",
        })),
      })
    const pausedAnswer = (action: string) => [409, "paused", action]
    const answer = (r: any) => [r.status, r.data.code, r.data.action]

    it("a price_changes, global or store pause stops store price writes; lifted, they go through (AG-015-09)", async () => {
      for (const [scope, target] of [
        ["price_changes"],
        ["global"],
        ["action_category", "restricted"],
        ["store", storeA.id],
      ] as const) {
        expect((await pause(scope, target)).status).toBe(201)
        expect([
          scope,
          ...answer(await writePrices(storeA, PRICE_A + 100)),
        ]).toEqual([scope, ...pausedAnswer("price.apply")])
        expect(Object.values(await listPrices(storeA))).toEqual(
          good.variants.map(() => PRICE_A)
        )
        if (scope === "store") {
          // Another store's pause does not stop this store.
          expect((await writePrices(storeB, PRICE_B + 100)).status).toBe(200)
        }
        expect((await lift(scope, target)).status).toBe(201)
      }
      // Other domains' pauses do not stop price writes.
      await pause("publication")
      await pause("customer_messages")
      await pause("advertising")
      expect((await writePrices(storeA, PRICE_A + 100)).status).toBe(200)
      expect(Object.values(await listPrices(storeA))).toEqual(
        good.variants.map(() => PRICE_A + 100)
      )
    })

    it("a publication pause stops publishing without using the approval; lifted, the same approval publishes (AG-015-09)", async () => {
      await validate(storeA)
      const a = await launch(storeA)
      expect((await pause("publication")).status).toBe(201)
      const r = await publishVia(a.pkg.id, a.publication)
      expect(answer(r)).toEqual(pausedAnswer("publication.publish"))
      expect(await product()).toMatchObject({ status: "draft" })
      expect(await shopperPrice(storeA, "nl")).toBeNull()
      expect(
        (await lifecycle().getApproval(a.publication)).consumed_at
      ).toBeFalsy()
      expect(
        (await profiles().listPublicationEvents({ store_id: storeA.id })).events
      ).toHaveLength(0)
      // A store pause for B does not stop A; a store pause for A does.
      await lift("publication")
      await pause("store", storeA.id)
      expect(answer(await publishVia(a.pkg.id, a.publication))).toEqual(
        pausedAnswer("publication.publish")
      )
      await lift("store", storeA.id)
      await pause("store", storeB.id)
      await pause("price_changes")

      const ok = await publishVia(a.pkg.id, a.publication)
      expect([ok.status, ok.data.code]).toEqual([201, undefined])
      expect(await product()).toEqual({
        status: "published",
        channels: [storeA.sales_channel_id],
      })
      expect(await shopperPrice(storeA, "nl")).toBe(PRICE_A / 100)
    })

    it("the recovery job undoes, not finishes, a stopped publication while publication is paused, and skips it while governance cannot answer (AG-015-09)", async () => {
      await validate(storeA)
      const a = await launch(storeA)
      const real = containerLaunchDeps(container)
      let dead = false
      const stopped = () => {
        dead = true
        throw new Error("process stopped")
      }
      const alive =
        <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
        async (...args: A): Promise<R> => {
          if (dead) throw new Error("process stopped")
          return fn(...args)
        }
      const c = real.catalogue
      // The process stops at its first Medusa write, after the approval was
      // consumed, and can record nothing afterwards: the event stays pending.
      const dying: LaunchDeps = {
        ...real,
        catalogue: {
          product: alive(c.product),
          contentFacts: alive(c.contentFacts),
          setStorePrices: async () => stopped(),
          removeStorePrices: async () => stopped(),
          link: async () => stopped(),
          unlink: async () => stopped(),
          setStatus: async () => stopped(),
        },
        stores: Object.assign(Object.create(real.stores), {
          finishPublicationEvent: alive(
            real.stores.finishPublicationEvent.bind(real.stores)
          ),
        }),
      }
      await expect(
        publish(
          dying,
          { package_id: a.pkg.id, approval_id: a.publication },
          { actor_type: "admin", actor_id: userId }
        )
      ).rejects.toThrow()
      const [pending] = (
        await real.stores.listPublicationEvents({ status: "pending" })
      ).events
      expect(pending?.approval_id).toBe(a.publication)
      expect(
        (await lifecycle().getApproval(a.publication)).consumed_at
      ).toBeTruthy()

      const later = (): LaunchDeps => ({
        ...containerLaunchDeps(container),
        now: () => new Date(Date.now() + 6 * 60 * 1000),
      })
      // Governance cannot answer (IR-W2-55 M1): the event is neither undone
      // nor finished; it stays pending for the next run.
      const broken = {
        resolve: () => ({
          authorize: async () => ({ decision: "deny" }),
          confirm: async () => undefined,
          isPaused: async () => {
            throw new Error("governance unavailable")
          },
        }),
      }
      expect(
        await recoverPublications({
          ...later(),
          pauseStatus: pauseStatus(broken),
        })
      ).toEqual({ checked: 1, applied: 0, failed: 0, skipped: 1 })
      expect((await real.stores.getPublicationEvent(pending.id))?.status).toBe(
        "pending"
      )
      expect(await shopperPrice(storeA, "nl")).toBeNull()

      // A definite pause undoes it.
      await pause("publication")
      expect(await recoverPublications(later())).toEqual({
        checked: 1,
        applied: 0,
        failed: 1,
        skipped: 0,
      })
      expect((await real.stores.getPublicationEvent(pending.id))?.status).toBe(
        "failed"
      )
      expect(await product()).toMatchObject({ status: "draft" })
      expect((await product()).channels).not.toContain(storeA.sales_channel_id)
      expect(await shopperPrice(storeA, "nl")).toBeNull()
    })

    it("a snapshot restore erases the pause; re-activating it as the runbook says stops every guarded path again (IR-W2-04 H1, AG-015-09)", async () => {
      await validate(storeA)
      const a = await launch(storeA)
      const knex = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      const messagePaused = () =>
        messagePauseCheck(container)({
          action: "customer_message.send",
          sales_channel_id: storeA.sales_channel_id,
        })
      const active = async () =>
        (await get("/admin/ac/governance/pauses?active_only=true")).data
          .current as any[]

      // Snapshot T: the pause events that exist before the incident.
      const atT: string[] = await knex("pause_switch_event").pluck("id")
      // Incident: the operator pauses everything, then restores snapshot T.
      expect((await pause("global")).status).toBe(201)
      expect(answer(await writePrices(storeA, PRICE_A + 100))).toEqual(
        pausedAnswer("price.apply")
      )
      expect(await messagePaused()).toBe(true)

      // SIMULATED restore of snapshot T: pause_switch_event holds only the
      // rows of T, and the restarted backend has no pause cache.
      await knex("pause_switch_event").whereNotIn("id", atT).delete()
      await pauseCache()
      // The hazard of H1: the containment pause is gone.
      expect(await active()).toEqual([])
      expect(await messagePaused()).toBe(false)

      // Runbook (backup-restore.md section 4 step 6): with only the backend
      // started, re-activate `global` and confirm it before the worker runs.
      expect((await pause("global")).status).toBe(201)
      expect(await active()).toEqual([
        expect.objectContaining({ scope: "global" }),
      ])
      expect(answer(await writePrices(storeA, PRICE_A + 100))).toEqual(
        pausedAnswer("price.apply")
      )
      expect(answer(await publishVia(a.pkg.id, a.publication))).toEqual(
        pausedAnswer("publication.publish")
      )
      expect(await messagePaused()).toBe(true)
      expect(Object.values(await listPrices(storeA))).toEqual(
        good.variants.map(() => PRICE_A)
      )
      expect(await product()).toMatchObject({ status: "draft" })

      // Reconciled: lifting the pause lets the paths act again.
      expect((await lift("global")).status).toBe(201)
      const ok = await publishVia(a.pkg.id, a.publication)
      expect([ok.status, ok.data.code]).toEqual([201, undefined])
      expect(await messagePaused()).toBe(false)
    })

    it("rolls back one store's link and prices only, and never puts a product online again", async () => {
      await validate(storeA)
      await validate(storeB)
      const a = await launch(storeA)
      const pa = await publishVia(a.pkg.id, a.publication)
      const b = await launch(storeB)
      expect((await publishVia(b.pkg.id, b.publication)).status).toBe(201)

      // A live product's price needs a price approval, which no route grants yet.
      const edit = await post(`/admin/ac/stores/${storeA.id}/prices`, {
        prices: [
          { variant_id: good.variants[0], amount: 4995, currency: "eur" },
        ],
      })
      expect([edit.status, edit.data.code]).toEqual([
        409,
        "price_approval_required",
      ])

      // A later change of store A's price outside the publication.
      await setStorePrice(storeA, 4995)
      await profiles().markRestarted(storeA.id)
      const pricesB = await listPrices(storeB)

      const notLatest = await post("/admin/ac/launch/rollback", {
        event_id: "pubevt_missing",
        store_id: storeA.id,
      })
      expect(notLatest.status).toBe(404)
      // Contract 12 (AG-015-08e): the store scope is required, and another
      // store's event reads as unknown.
      const unscoped = await post("/admin/ac/launch/rollback", {
        event_id: pa.data.event.id,
      })
      expect([unscoped.status, unscoped.data.code]).toEqual([
        400,
        "store_required",
      ])
      const cross = await post("/admin/ac/launch/rollback", {
        event_id: pa.data.event.id,
        store_id: storeB.id,
      })
      expect(cross.status).toBe(404)
      const r = await post("/admin/ac/launch/rollback", {
        event_id: pa.data.event.id,
        store_id: storeA.id,
      })
      expect([r.status, r.data.code]).toEqual([201, undefined])
      expect(r.data.event).toMatchObject({
        kind: "rollback",
        status: "applied",
        store_id: storeA.id,
        after: { product_status: "published", store: { linked: false } },
      })
      // Store A: unlinked, its price as before the publication.
      expect(Object.values(await listPrices(storeA))).toEqual(
        good.variants.map(() => PRICE_A)
      )
      expect(await shopperPrice(storeA, "nl")).toBeNull()
      // Store B untouched.
      expect(await listPrices(storeB)).toEqual(pricesB)
      expect(await shopperPrice(storeB, "de")).toBe(PRICE_B / 100)
      expect(await product()).toEqual({
        status: "published",
        channels: [storeB.sales_channel_id],
      })
      expect(await state()).toBe(7)

      // Rolling back the rollback would publish A again: refused.
      const back = await post("/admin/ac/launch/rollback", {
        event_id: r.data.event.id,
        store_id: storeA.id,
      })
      expect([back.status, back.data.code]).toEqual([
        409,
        "rollback_would_publish",
      ])
      // The publish is no longer A's latest event.
      const old = await post("/admin/ac/launch/rollback", {
        event_id: pa.data.event.id,
        store_id: storeA.id,
      })
      expect([old.status, old.data.code]).toEqual([409, "rollback_not_latest"])
      const key = await post(
        "/admin/ac/launch/rollback",
        { event_id: pa.data.event.id, store_id: storeA.id },
        apiKey
      )
      expect(key.status).toBe(403)
    })
  },
})
