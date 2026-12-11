import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createProductCategoriesWorkflow,
  deleteProductsWorkflow,
  updateProductsWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { SupplierTestServer, acmeCatalogue } from "../fixtures/supplier-server"
import { translateOptionTitles } from "../fixtures/option-titles"
import { seedDemo } from "../../src/scripts/seed-demo"
import lifecycleBackfill from "../../src/scripts/lifecycle-backfill"
import researchGenerate from "../../src/scripts/research-generate"
import researchScore from "../../src/scripts/research-score"
import validationExpire, {
  EXPIRE_CLI_ACTOR_ID,
} from "../../src/scripts/validation-expire"
import validationExpiry from "../../src/jobs/validation-expiry"
import { runSync } from "../../src/lib/supplier/orchestrator/run"
import { acmeTestSupplier } from "../../src/lib/supplier/connectors/examples/acme-test"
import { containerValidationDeps } from "../../src/lib/validation/run/medusa"
import {
  addAttestation,
  addCostInput,
  readEligibility,
  runValidation,
  validationLockKey,
} from "../../src/lib/validation/run/run"
import { LIFECYCLE_MODULE } from "../../src/modules/lifecycle"
import { PRODUCT_VALIDATION_MODULE } from "../../src/modules/product-validation"
import { SUPPLIER_CATALOGUE_MODULE } from "../../src/modules/supplier-catalogue"
import { SUPPLIER_MODULE } from "../../src/modules/supplier"
import { storeSetup } from "../../src/modules/store-launch/setup"

/**
 * Validation expiry against the real modules (product-lifecycle.md sections
 * 7.1 and 7.2): the sweep job, the hooks after a sync run and an accepted
 * cost alert, and the CLI. The link is validated for one NL store with its
 * own price list. The test runner restores the database after every test, so
 * each starts with a validated link (state 5) as `beforeAll` left it.
 */

applyTestEnv()
process.env.SUPPLIER_ADMIN_RATE_LIMIT = "1000"
process.env.SUPPLIER_TEST_ALLOW_LOCALHOST = "1"
process.env.CATALOGUE_IMAGE_HOSTS = "img.example.test"
process.env.SUPPLIER_ACME_EXPIRY__API_KEY = "fixture-only-secret"
jest.setTimeout(240 * 1000)

/** Not shared: another spec's app can stop before it releases its Redis lock. */
const SUPPLIER_ID = "acme-expiry"
const ADMIN = { actor_type: "admin" as const, actor_id: "user_test" }

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let link_id = ""
    let product_id = ""
    let run_id = ""
    let store_id = ""
    const server = new SupplierTestServer()
    const ok = { validateStatus: () => true }

    const lifecycle = () => container.resolve(LIFECYCLE_MODULE) as any
    const state = (): Promise<number | null> =>
      lifecycle().currentState(link_id)
    const run = () =>
      (container.resolve(PRODUCT_VALIDATION_MODULE) as any).getRun(run_id)
    const deps = () => containerValidationDeps(container)
    const expire = (...args: string[]) =>
      validationExpire({ container, args } as any) as Promise<any>

    const sync = async (
      kind: "full_import" | "stock_only" | "price_only",
      domain: "catalogue" | "stock" | "cost"
    ) => {
      const r = await runSync(container, {
        supplier_id: SUPPLIER_ID,
        kind,
        domain,
        trigger: "manual",
      })
      expect([kind, r.status]).toEqual([kind, "succeeded"])
    }
    /** The supplier's next answer for the first variant. */
    const supplierSays = (
      patch: Partial<(typeof server.products)[0]["variants"][0]>
    ) => {
      const p = server.products[0]
      p.updated_at = new Date().toISOString()
      Object.assign(p.variants[0], patch)
    }
    /** The German title a customer reads: the de-DE row overrides the base. */
    async function setTitle(title: string) {
      const translation = container.resolve(Modules.TRANSLATION) as any
      const [row] = await translation.listTranslations({
        reference_id: product_id,
        locale_code: "de-DE",
      })
      await translation.updateTranslations([
        { id: row.id, translations: { ...row.translations, title } },
      ])
    }

    /**
     * Does something that starts a background hook and waits until the hook
     * has let go of the link. A hook still running after the test would read
     * the database while the runner restores it.
     */
    async function withHook<T>(act: () => Promise<T>): Promise<T> {
      const locking = container.resolve(Modules.LOCKING)
      const release = jest.spyOn(locking, "release")
      try {
        const result = await act()
        const released = () =>
          release.mock.calls.findIndex(
            ([key]) => key === validationLockKey(link_id)
          )
        for (let i = 0; i < 400 && released() < 0; i++)
          await new Promise((r) => setTimeout(r, 50))
        expect(released()).toBeGreaterThanOrEqual(0)
        await release.mock.results[released()].value
        return result
      } finally {
        release.mockRestore()
      }
    }

    async function becomesExpired(reason: string) {
      expect(await state()).toBe(3)
      expect(await run()).toMatchObject({
        effective_status: "expired",
        expired_reason: reason,
      })
      const events = await lifecycle().listEvents(link_id)
      expect(events.at(-1)).toMatchObject({
        from: 5,
        to: 3,
        actor_type: "system",
        evidence_ref: run_id,
        rule_version: "validation-v1",
      })
    }
    async function staysValid() {
      let r = await expire(link_id)
      for (let i = 0; i < 100 && r.outcome === "busy"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        r = await expire(link_id)
      }
      expect(r).toMatchObject({ outcome: "unchanged" })
      expect(await state()).toBe(5)
      expect((await run()).expired_at).toBeNull()
    }

    beforeAll(async () => {
      container = getContainer()
      const seed = await seedDemo(container)
      await createProductCategoriesWorkflow(container).run({
        input: {
          product_categories: [
            { name: "Test", handle: "test-category", is_active: true },
          ],
        },
      })
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "validation-expiry@example.test" })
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

      await server.start()
      server.requireHeader = { name: "X-Api-Key", value: "fixture-only-secret" }
      server.products = acmeCatalogue(1).map((p) => ({
        ...p,
        updated_at: new Date(Date.now() - 60_000).toISOString(),
        description_nl: "Synthetisch testproduct nummer 1.",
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
        auth: { ...config.auth, secret_ref: "SUPPLIER_ACME_EXPIRY__API_KEY" },
        mapping: {
          ...config.mapping,
          fields: {
            ...config.mapping.fields,
            "description.nl-NL": "description_nl",
          },
        },
      })
      await registry.setStatus(SUPPLIER_ID, "active")
      await sync("full_import", "catalogue")
      await sync("stock_only", "stock")
      await sync("price_only", "cost")

      const link = (
        await (
          container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
        ).findProductLinks(SUPPLIER_ID, ["ACME-P1"])
      ).get("ACME-P1")
      link_id = link.id
      product_id = link.product_id
      await translateOptionTitles(container, [product_id])
      await updateProductVariantsWorkflow(container).run({
        input: {
          product_variants: link.variants.map((v: any) => ({
            id: v.variant_id,
            prices: [{ currency_code: "eur", amount: 39.95 }],
          })),
        },
      })
      await updateProductsWorkflow(container).run({
        input: {
          selector: { id: product_id },
          update: {
            thumbnail: "/demo/mug.svg",
            images: [{ url: "/demo/mug.svg" }],
          },
        },
      })
      // A store with its own price (section 7.2); runs are for it.
      const { store } = await storeSetup(container).createStore({
        name: "Expiry store",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "https://nl.expiry.example.test",
        stock_location_id: seed.stock_location_id,
      })
      store_id = store.id
      await storeSetup(container).setStorePrices(
        store_id,
        link.variants.map((v: any) => ({
          variant_id: v.variant_id,
          amount: 3995,
          currency: "eur",
        }))
      )
      // No host is allowed from here on, so no image check opens a connection.
      process.env.CATALOGUE_IMAGE_HOSTS = ""
      await lifecycleBackfill({ container, args: [] } as any)
      await researchGenerate({ container, args: [] } as any)
      await researchScore({ container, args: [] } as any)

      for (const market of ["nl", "de"] as const)
        for (const [id, kind, value] of [
          [null, "payment_fee_bp", "200"],
          [null, "payment_fee_fixed_minor", "25"],
          [link_id, "shipping_cost_minor", "495"],
        ] as const)
          await addCostInput(
            deps(),
            { link_id: id, market, kind, value },
            user.id
          )
      const { hash } = (await readEligibility(deps(), link_id)).catalogue
      for (const kind of ["safety", "legal", "ip", "claims"] as const)
        await addAttestation(
          deps(),
          {
            link_id,
            kind,
            decision: "confirmed",
            reason_code: "evidence_reviewed",
            catalogue_hash: hash,
          },
          user.id
        )
      const r = await runValidation(deps(), link_id, ADMIN, store_id)
      expect(r.transition).toEqual({ from: 4, to: 5 })
      run_id = r.run.id
    })
    afterAll(() => server.stop())

    it("the sweep leaves unchanged data alone and expires an edited product", async () => {
      await validationExpiry(container)
      expect(await state()).toBe(5)
      await setTitle("Testprodukt zwei")
      await validationExpiry(container)
      await becomesExpired("catalogue_changed")
      // Nothing left to do.
      const events = (await lifecycle().listEvents(link_id)).length
      await validationExpiry(container)
      expect(await lifecycle().listEvents(link_id)).toHaveLength(events)
    })

    it("expires once when two processes sweep at the same time", async () => {
      await setTitle("Testprodukt zwei")
      await Promise.all([expire("all"), expire("all"), expire("all")])
      const events = await lifecycle().listEvents(link_id)
      expect(events.filter((e: any) => e.from === 5)).toHaveLength(1)
      expect(events.at(-1).actor_id).toBe(EXPIRE_CLI_ACTOR_ID)
    })

    it("expires a sold-out product after the stock run, but not for a new quantity", async () => {
      supplierSays({ qty: 3 })
      await withHook(() => sync("stock_only", "stock"))
      await staysValid()
      supplierSays({ availability: "nicht verfügbar", qty: 0 })
      await withHook(() => sync("stock_only", "stock"))
      await becomesExpired("sellability_changed")
    })

    it("keeps a small cost change, and a large one until it is accepted", async () => {
      // 11.50 to 12.00 is 434 basis points; the threshold is 1000.
      supplierSays({ net_price: "12,00" })
      await withHook(() => sync("price_only", "cost"))
      await staysValid()

      supplierSays({ net_price: "15,00" })
      await withHook(() => sync("price_only", "cost"))
      await staysValid()
      expect(
        (await readEligibility(deps(), link_id, store_id)).warnings
      ).toEqual(["pending_cost_alert"])

      const { data } = await api.get(
        "/admin/ac/suppliers/price-alerts?status=open",
        admin
      )
      const alert = data.alerts.find(
        (a: any) => a.pending_cost?.amount_minor === "1500"
      )
      const r = await withHook<any>(() =>
        api.post(
          `/admin/ac/suppliers/price-alerts/${alert.id}`,
          { decision: "accept" },
          { ...ok, ...admin }
        )
      )
      expect(r.status).toBe(200)
      await becomesExpired("supplier_cost_changed")
    })

    it("keeps the run when the cost alert is rejected", async () => {
      supplierSays({ net_price: "15,00" })
      await withHook(() => sync("price_only", "cost"))
      const { data } = await api.get(
        "/admin/ac/suppliers/price-alerts?status=open",
        admin
      )
      const r = await api.post(
        `/admin/ac/suppliers/price-alerts/${data.alerts[0].id}`,
        { decision: "reject" },
        { ...ok, ...admin }
      )
      expect(r.status).toBe(200)
      await staysValid()
    })

    it("expires a deleted product and a deleted link with their own reason", async () => {
      await deleteProductsWorkflow(container).run({
        input: { ids: [product_id] },
      })
      expect(await expire(link_id, "dry-run")).toMatchObject({
        reasons: ["product_deleted"],
      })
      await (
        container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
      ).deleteSupplierProductLinks([link_id])
      await validationExpiry(container)
      await becomesExpired("link_deleted")
    })

    it("leaves a link that a run holds for later", async () => {
      await setTitle("Testprodukt zwei")
      const locking = container.resolve(Modules.LOCKING)
      const key = validationLockKey(link_id)
      await locking.acquire(key, { ownerId: "other", expire: 60 })
      expect(await expire("all")).toMatchObject({ checked: 1, busy: 1 })
      expect(await state()).toBe(5)
      await locking.release(key, { ownerId: "other" })
      expect(await expire("all")).toMatchObject({ checked: 1, expired: 1 })
    })

    it("dry run changes nothing", async () => {
      await setTitle("Testprodukt zwei")
      expect(await expire("all", "dry-run")).toMatchObject({ expired: 1 })
      expect(await expire(link_id, "dry-run")).toMatchObject({
        outcome: "expired",
        reasons: ["catalogue_changed"],
        transition: { from: 5, to: 3 },
      })
      expect(await state()).toBe(5)
      expect((await run()).expired_at).toBeNull()
    })

    it("answers not found for an unknown link", async () => {
      await expect(expire("splink_nope")).rejects.toMatchObject({
        code: "not_found",
      })
    })
  },
})
