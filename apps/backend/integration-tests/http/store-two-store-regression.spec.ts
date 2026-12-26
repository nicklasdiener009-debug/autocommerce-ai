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
import { applyTestEnv, NL_ADDRESS, TEST_EMAIL, TEST_ENV } from "../helpers"
import { SupplierTestServer, acmeCatalogue } from "../fixtures/supplier-server"
import { translateOptionTitles } from "../fixtures/option-titles"
import { GPSR_SAFETY } from "../fixtures/gpsr"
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
import { PRICING_MODULE } from "../../src/modules/pricing"
import { LIFECYCLE_MODULE } from "../../src/modules/lifecycle"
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
process.env.SUPPLIER_ADMIN_RATE_LIMIT = "1000"
process.env.VALIDATION_ADMIN_RATE_LIMIT = "1000"
process.env.STORES_ADMIN_RATE_LIMIT = "1000"
process.env.LAUNCH_ADMIN_RATE_LIMIT = "1000"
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

    // Launch by-id routes need the package's store scope (AG-015-08e).
    const storeOfPackage = new Map<string, string>()

    async function buildPackage(store: Store) {
      const r = await post("/admin/ac/launch/packages", {
        link_id: good.link_id,
        store_id: store.id,
      })
      expect([r.status, r.data.code]).toEqual([201, undefined])
      storeOfPackage.set(r.data.package.id, store.id)
      return r.data.package
    }

    async function approve(
      package_id: string,
      subject_type: "launch" | "publication",
      extra: Record<string, unknown> = {}
    ): Promise<string> {
      const r = await post(
        `/admin/ac/launch/packages/${package_id}/approvals`,
        {
          subject_type,
          store_id: storeOfPackage.get(package_id),
          ...extra,
        }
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
      const launchApproval = await approve(pkg.id, "launch")
      if (accept) {
        const accepted = await post(
          `/admin/ac/launch/packages/${pkg.id}/accept`,
          { approval_id: launchApproval, store_id: store.id }
        )
        expect([accepted.status, accepted.data.code]).toEqual([200, undefined])
      }
      return {
        pkg,
        launchApproval,
        publication: await approve(pkg.id, "publication"),
      }
    }

    const publishVia = (package_id: string, approval_id: string, h = admin) =>
      post(
        "/admin/ac/launch/publish",
        { package_id, approval_id, store_id: storeOfPackage.get(package_id) },
        h
      )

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
      const { data: meta } = await query.graph({
        entity: "product",
        fields: ["id", "metadata"],
        filters: { id: good.product_id },
      })
      await updateProductsWorkflow(container).run({
        input: {
          selector: { id: good.product_id },
          update: {
            thumbnail: "/demo/mug.svg",
            // GPSR gate stays on: the imported product carries safety data.
            metadata: {
              ...((meta[0] as any).metadata ?? {}),
              ac_safety: GPSR_SAFETY,
            },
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

    const cartIn = async (store: Store, country: "nl" | "de") => {
      const c = await api.post(
        "/store/carts",
        { region_id: seed.region_ids[country] },
        { ...ok, headers: { "x-publishable-api-key": keys[store.id] } }
      )
      expect(c.status).toBe(200)
      return c.data.cart.id as string
    }
    const addLine = (store: Store, cartId: string) =>
      api.post(
        `/store/carts/${cartId}/line-items`,
        { variant_id: good.variants[0], quantity: 1 },
        { ...ok, headers: { "x-publishable-api-key": keys[store.id] } }
      )

    /**
     * An order as checkout leaves it, with a system-provider payment that is
     * authorised and not captured (no Stripe; the Stripe path is covered by
     * store-checkout-amount.spec.ts).
     */
    async function placeOrder(store: Store, unitPrice: number) {
      const order: any = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: store.sales_channel_id,
        email: "two-store@example.test",
        items: [
          {
            title: "Two-store test item",
            variant_id: good.variants[0],
            quantity: 1,
            unit_price: unitPrice,
          },
        ],
      } as any)
      const payments = container.resolve(Modules.PAYMENT)
      const [pc] = await payments.createPaymentCollections([
        { currency_code: "eur", amount: unitPrice },
      ])
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: order.id },
        [Modules.PAYMENT]: { payment_collection_id: pc.id },
      })
      const session = await payments.createPaymentSession(pc.id, {
        provider_id: "pp_system_default",
        amount: unitPrice,
        currency_code: "eur",
        data: {},
      })
      await payments.authorizePaymentSession(session.id, {})
      return order.id as string
    }

    async function orderRow(id: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "order",
        fields: [
          "id",
          "status",
          "sales_channel_id",
          "items.unit_price",
          "payment_collections.payments.canceled_at",
        ],
        filters: { id },
      })
      return JSON.parse(JSON.stringify(data[0]))
    }

    it("runs two stores through publish, cart, order, cancel and unpublish without leaking price or channel", async () => {
      await validate(storeA)
      await validate(storeB)
      const a = await launch(storeA)
      const b = await launch(storeB)
      for (const [s, p] of [
        [storeA, a],
        [storeB, b],
      ] as const) {
        const r = await publishVia(p.pkg.id, p.publication)
        expect([s.id, r.status, r.data.code]).toEqual([s.id, 201, undefined])
      }

      // Carts: each store's own price, and a key cannot reach the other
      // store's cart.
      const cartA = await cartIn(storeA, "nl")
      const cartB = await cartIn(storeB, "de")
      const la = await addLine(storeA, cartA)
      const lb = await addLine(storeB, cartB)
      expect([la.status, lb.status]).toEqual([200, 200])
      expect(la.data.cart.items[0].unit_price).toBe(PRICE_A / 100)
      expect(lb.data.cart.items[0].unit_price).toBe(PRICE_B / 100)
      const cross = await api.get(`/store/carts/${cartB}`, {
        ...ok,
        headers: { "x-publishable-api-key": keys[storeA.id] },
      })
      expect(cross.data?.cart?.items?.[0]?.unit_price).not.toBe(PRICE_A / 100)

      // Cart A is made ready for checkout before the store loses the product.
      const hk = {
        ...ok,
        headers: { "x-publishable-api-key": keys[storeA.id] },
      }
      expect(
        (
          await api.post(
            `/store/carts/${cartA}`,
            {
              email: TEST_EMAIL,
              shipping_address: NL_ADDRESS,
              billing_address: NL_ADDRESS,
            },
            hk
          )
        ).status
      ).toBe(200)
      const opts = await api.get(`/store/shipping-options?cart_id=${cartA}`, hk)
      expect(
        (
          await api.post(
            `/store/carts/${cartA}/shipping-methods`,
            { option_id: opts.data.shipping_options[0].id },
            hk
          )
        ).status
      ).toBe(200)

      // Orders land in their own channel at their own price.
      const orderA = await placeOrder(storeA, PRICE_A / 100)
      const orderB = await placeOrder(storeB, PRICE_B / 100)
      expect(await orderRow(orderA)).toMatchObject({
        sales_channel_id: storeA.sales_channel_id,
      })
      expect(await orderRow(orderB)).toMatchObject({
        sales_channel_id: storeB.sales_channel_id,
      })

      // A base price edit moves neither store price nor a placed order.
      await updateProductVariantsWorkflow(container).run({
        input: {
          product_variants: [
            {
              id: good.variants[0],
              prices: [{ currency_code: "eur", amount: 12.34 }],
            },
          ],
        },
      })
      expect(await shopperPrice(storeA, "nl")).toBe(PRICE_A / 100)
      expect(await shopperPrice(storeB, "de")).toBe(PRICE_B / 100)
      expect((await orderRow(orderA)).items[0].unit_price).toBe(PRICE_A / 100)

      // Cancelling A's order leaves B's order and both prices alone.
      const cancel = await post(`/admin/orders/${orderA}/cancel`, {})
      expect([cancel.status, cancel.data.code]).toEqual([200, undefined])
      expect((await orderRow(orderA)).status).toBe("canceled")
      expect((await orderRow(orderB)).status).not.toBe("canceled")
      expect(await shopperPrice(storeB, "de")).toBe(PRICE_B / 100)

      // FINAL-03: an open margin-floor alert in A holds the variant there
      // (not purchasable) until the alert resolves; B keeps selling it.
      const acPricing = container.resolve(PRICING_MODULE) as any
      const holdKey = {
        store_id: storeA.id,
        variant_id: good.variants[0],
        region_id: null,
      }
      await acPricing.raiseAlert({
        ...holdKey,
        kind: "margin_below_minimum",
        severity: "high",
        dedupe_key: `pricing:margin_below_minimum:${storeA.id}|${good.variants[0]}|`,
        details: {},
        seen_at: new Date(),
      })
      const heldAdd = await addLine(storeA, await cartIn(storeA, "nl"))
      expect([heldAdd.status, heldAdd.data.code]).toEqual([
        409,
        "product_not_available",
      ])
      expect((await addLine(storeB, await cartIn(storeB, "de"))).status).toBe(
        200
      )
      await acPricing.resolveAlerts(holdKey, [], new Date())
      expect((await addLine(storeA, await cartIn(storeA, "nl"))).status).toBe(
        200
      )

      // Unpublish A: its shoppers lose the product and cannot add it, the
      // placed orders stay, and B is untouched.
      const ua = await post("/admin/ac/launch/unpublish", {
        link_id: good.link_id,
        store_id: storeA.id,
      })
      expect([ua.status, ua.data.event?.status]).toEqual([201, "applied"])
      expect(await shopperPrice(storeA, "nl")).toBeNull()
      expect(await shopperPrice(storeB, "de")).toBe(PRICE_B / 100)
      const cartA2 = await cartIn(storeA, "nl")
      const late = await addLine(storeA, cartA2)
      expect([late.status, late.data.code]).toEqual([
        409,
        "product_not_available",
      ])
      // Cart creation with the item is refused too.
      const withItems = await api.post(
        "/store/carts",
        {
          region_id: seed.region_ids.nl,
          items: [{ variant_id: good.variants[0], quantity: 1 }],
        },
        { ...ok, headers: { "x-publishable-api-key": keys[storeA.id] } }
      )
      expect([withItems.status, withItems.data.code]).toEqual([
        409,
        "product_not_available",
      ])
      // A cart that already holds the line cannot start checkout.
      const start = await api.post(
        `/store/ac/checkout/${cartA}/start`,
        {},
        { ...ok, headers: { "x-publishable-api-key": keys[storeA.id] } }
      )
      expect([start.status, start.data.code]).toEqual([
        expect.any(Number),
        "item_unavailable",
      ])
      expect(start.status).toBeGreaterThanOrEqual(400)
      expect((await addLine(storeB, await cartIn(storeB, "de"))).status).toBe(
        200
      )
      expect((await orderRow(orderB)).sales_channel_id).toBe(
        storeB.sales_channel_id
      )

      // Admin routes cannot link the product back into the store by hand.
      const relink = await post(`/admin/products/${good.product_id}`, {
        sales_channels: [
          { id: storeA.sales_channel_id },
          { id: storeB.sales_channel_id },
        ],
      })
      expect([relink.status, relink.data.code]).toEqual([
        403,
        "store_channels_managed",
      ])
      expect((await product()).channels).toEqual([storeB.sales_channel_id])

      const ub = await post("/admin/ac/launch/unpublish", {
        link_id: good.link_id,
        store_id: storeB.id,
      })
      expect([ub.status, ub.data.event?.status]).toEqual([201, "applied"])
      expect(await shopperPrice(storeB, "de")).toBeNull()
      expect((await orderRow(orderB)).items[0].unit_price).toBe(PRICE_B / 100)
    })
  },
})
