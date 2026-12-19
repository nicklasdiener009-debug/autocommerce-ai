import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createPriceListsWorkflow,
  createPromotionsWorkflow,
  createProductCategoriesWorkflow,
  updateProductsWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { SupplierTestServer, acmeCatalogue } from "../fixtures/supplier-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import lifecycleBackfill from "../../src/scripts/lifecycle-backfill"
import researchGenerate from "../../src/scripts/research-generate"
import researchScore from "../../src/scripts/research-score"
import validationRun, {
  VALIDATION_CLI_ACTOR_ID,
} from "../../src/scripts/validation-run"
import { acmeTestSupplier } from "../../src/lib/supplier/connectors/examples/acme-test"
import { validationLockKey } from "../../src/lib/validation/run/run"
import { LIFECYCLE_MODULE } from "../../src/modules/lifecycle"
import { SUPPLIER_CATALOGUE_MODULE } from "../../src/modules/supplier-catalogue"
import { translateOptionTitles } from "../fixtures/option-titles"
import { SUPPLIER_MODULE } from "../../src/modules/supplier"
import { SUPPLIER_OFFER_MODULE } from "../../src/modules/supplier-offer"
import { storeSetup } from "../../src/modules/store-launch/setup"
import validationExpire from "../../src/scripts/validation-expire"

/**
 * Validation admin API and the PROMPT-006 lifecycle test (product-lifecycle.md
 * sections 7.1, 7.2 and 9): a synthetic supplier feed goes through the real
 * supplier pipeline, back-fill and research, then to state 5. Since PROMPT-007
 * (AG-007-04) every run is for a store: store A sells in NL, store B in DE,
 * each with its own `override` price list. The test runner restores the
 * database after every test, so each starts in state 4 as `beforeAll` left it.
 */

applyTestEnv()
process.env.SUPPLIER_ADMIN_RATE_LIMIT = "1000"
process.env.VALIDATION_ADMIN_RATE_LIMIT = "1000"
process.env.SUPPLIER_TEST_ALLOW_LOCALHOST = "1"
process.env.CATALOGUE_IMAGE_HOSTS = "img.example.test"
process.env.SUPPLIER_ACME_VALIDATION__API_KEY = "fixture-only-secret"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/validation"
/** Not shared: another spec's app can stop before it releases its Redis lock. */
const SUPPLIER_ID = "acme-validation"
const FEES = { payment_fee_bp: "200", payment_fee_fixed_minor: "25" }
/** Store prices in minor units. */
const PRICE_A = 3995
const PRICE_B = 4495

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    /** A valid token of an admin user that no longer exists. */
    let ghost: { headers: Record<string, string> }
    let userId = ""
    /** Sound product, and one with a bad GTIN and a remote image. */
    let good: { link_id: string; product_id: string; variants: string[] }
    let bad: typeof good
    /** Store A sells in NL, store B in DE (section 7.2). */
    let storeA: { id: string; sales_channel_id: string }
    let storeB: typeof storeA
    const server = new SupplierTestServer()
    const ok = { validateStatus: () => true }

    const get = (p: string, h = admin) =>
      api.get(`${BASE}${p}`, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...h })
    const link = async (store_id = storeA.id) =>
      (await get(`/links/${good.link_id}?store_id=${store_id}`)).data
    const validate = (link_id = good.link_id, store_id = storeA.id) =>
      post("/runs", { link_id, store_id })
    /** A store's own price for every listed variant, in minor units. */
    const setStorePrice = (
      store_id: string,
      variants: string[],
      amount: number
    ) =>
      storeSetup(container).setStorePrices(
        store_id,
        variants.map((variant_id) => ({ variant_id, amount, currency: "eur" }))
      )
    const state = (link_id = good.link_id): Promise<number | null> =>
      (container.resolve(LIFECYCLE_MODULE) as any).currentState(link_id)

    async function sync(kind: string) {
      for (let retry = 0; retry < 300; retry++) {
        const r = await api.post(
          `/admin/ac/suppliers/${SUPPLIER_ID}/sync`,
          { kind },
          { ...ok, ...admin }
        )
        if (r.status === 409) {
          await new Promise((resolve) => setTimeout(resolve, 50))
          continue
        }
        for (let i = 0; i < 600; i++) {
          const { data } = await api.get(
            `/admin/ac/suppliers/runs/${r.data.run.id}`,
            { ...ok, ...admin }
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

    const resultOf = async (
      run_id: string,
      check_id: string,
      store_id = storeA.id
    ) =>
      (await get(`/runs/${run_id}?store_id=${store_id}`)).data.run.results.find(
        (x: any) => x.check_id === check_id
      )

    const setPrice = (variant_id: string, amount: number) =>
      updateProductVariantsWorkflow(container).run({
        input: {
          product_variants: [
            { id: variant_id, prices: [{ currency_code: "eur", amount }] },
          ],
        },
      })
    /** The German title a customer reads: the de-DE row overrides the base. */
    async function setTitle(title: string) {
      const translation = container.resolve(Modules.TRANSLATION) as any
      const [row] = await translation.listTranslations({
        reference_id: good.product_id,
        locale_code: "de-DE",
      })
      await translation.updateTranslations([
        { id: row.id, translations: { ...row.translations, title } },
      ])
      expect((await link()).catalogue.content["de-DE"].title).toBe(title)
    }

    async function attest(
      kind: string,
      patch: Record<string, unknown> = {},
      h = admin
    ) {
      return post(
        `/links/${good.link_id}/attestations`,
        {
          kind,
          decision: "confirmed",
          reason_code: "evidence_reviewed",
          catalogue_hash: (await link()).catalogue.hash,
          ...patch,
        },
        h
      )
    }
    const attestAll = async () => {
      for (const kind of ["safety", "legal", "ip"])
        expect((await attest(kind)).status).toBe(201)
    }

    async function enterCosts() {
      for (const market of ["nl", "de"]) {
        for (const [kind, value] of Object.entries(FEES))
          expect(
            (await post("/cost-inputs", { market, kind, value })).status
          ).toBe(201)
        const r = await post(`/links/${good.link_id}/cost-inputs`, {
          market,
          kind: "shipping_cost_minor",
          value: "495",
        })
        expect(r.data.cost_input).toMatchObject({ market, entered_by: userId })
      }
    }
    async function reachState5() {
      await enterCosts()
      await attestAll()
      expect((await attest("claims")).status).toBe(201)
      const r = await validate()
      expect(r.data.transition).toEqual({ from: 4, to: 5 })
    }

    /** Prices, status, sales channels and supplier offers: never written by validation. */
    async function untouchable() {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: [
          "id",
          "status",
          "updated_at",
          "sales_channels.id",
          "variants.id",
          "variants.updated_at",
          "variants.price_set.prices.id",
          "variants.price_set.prices.amount",
          "variants.price_set.prices.currency_code",
          "variants.price_set.prices.updated_at",
        ],
        filters: { id: [good.product_id, bad.product_id] },
      })
      const offers = await (
        container.resolve(SUPPLIER_OFFER_MODULE) as any
      ).listSupplierOffers({}, { take: null })
      const byId = (a: any, b: any) => (a.id < b.id ? -1 : 1)
      for (const p of data as any[]) {
        p.variants.sort(byId)
        for (const v of p.variants) v.price_set.prices.sort(byId)
      }
      return JSON.stringify([
        [...(data as any[])].sort(byId),
        offers.sort(byId),
        server.requests.length,
      ])
    }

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
        .createUsers({ email: "validation-routes@example.test" })
      userId = user.id
      const bearer = (actor_id: string) => ({
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: actor_id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      })
      admin = bearer(user.id)
      ghost = bearer("user_deleted")
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "validation test agent key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }

      // Supplier feed through the real pipeline.
      await server.start()
      server.requireHeader = { name: "X-Api-Key", value: "fixture-only-secret" }
      server.products = acmeCatalogue(2).map((p, i) => ({
        ...p,
        updated_at: new Date(Date.now() - 60_000).toISOString(),
        description_nl: `Synthetisch testproduct nummer ${i + 1}.`,
        variants: p.variants.map((v, j) => ({
          ...v,
          ...(j === 0 ? { ean: i === 0 ? "4006381333931" : "123456" } : {}),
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
        auth: {
          ...config.auth,
          secret_ref: "SUPPLIER_ACME_VALIDATION__API_KEY",
        },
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
      ).findProductLinks(SUPPLIER_ID, ["ACME-P1", "ACME-P2"])
      ;[good, bad] = ["ACME-P1", "ACME-P2"].map((id) => {
        const l = links.get(id)
        return {
          link_id: l.id,
          product_id: l.product_id,
          variants: l.variants.map((v: any) => v.variant_id),
        }
      })

      // What an operator does in the admin: the Dutch option title, which the
      // feed does not have, prices and a checked image.
      await translateOptionTitles(container, [good.product_id, bad.product_id])
      for (const id of [...good.variants, ...bad.variants])
        await setPrice(id, 39.95)
      // Two stores, each with its own price list (section 7.2).
      const stores = []
      for (const [name, market, locales] of [
        ["Validation store A", "nl", ["nl-NL"]],
        ["Validation store B", "de", ["de-DE"]],
      ] as const)
        stores.push(
          (
            await storeSetup(container).createStore({
              name,
              market,
              locales,
              storefront_url: `https://${market}.validation.example.test`,
              stock_location_id: seed.stock_location_id,
            })
          ).store
        )
      ;[storeA, storeB] = stores
      await setStorePrice(
        storeA.id,
        [...good.variants, ...bad.variants],
        PRICE_A
      )
      await setStorePrice(storeB.id, good.variants, PRICE_B)
      await updateProductsWorkflow(container).run({
        input: {
          selector: { id: good.product_id },
          update: {
            thumbnail: "/demo/mug.svg",
            images: [{ url: "/demo/mug.svg" }],
          },
        },
      })

      await lifecycleBackfill({ container, args: [] } as any)
      expect(await state()).toBe(2)
      await researchGenerate({ container, args: [] } as any)
      await researchScore({ container, args: [] } as any)
      expect(await state()).toBe(4)
      expect(await state(bad.link_id)).toBe(4)
      // No host is allowed from here on, so no image check opens a connection.
      process.env.CATALOGUE_IMAGE_HOSTS = ""
    })
    afterAll(() => server.stop())

    it("answers 401 without admin auth and has nothing under /store", async () => {
      const pk = { headers: { "x-publishable-api-key": seed.publishable_key } }
      const id = good.link_id
      for (const h of [{ headers: {} }, pk]) {
        for (const p of ["/runs", "/runs/vrun_x", `/links/${id}`])
          expect([p, (await get(p, h as any)).status]).toEqual([p, 401])
        for (const p of [
          "/runs",
          "/cost-inputs",
          `/links/${id}/cost-inputs`,
          `/links/${id}/attestations`,
        ])
          expect([p, (await post(p, {}, h as any)).status]).toEqual([p, 401])
      }
      expect(
        (await api.get("/store/ac/validation/runs", { ...ok, ...pk })).status
      ).toBe(404)
    })

    it("refuses a link that research has not evaluated", async () => {
      await (container.resolve(LIFECYCLE_MODULE) as any).recordTransition({
        link_id: good.link_id,
        from: 4,
        to: 3,
        actor: { actor_type: "system", actor_id: "test" },
        evidence_ref: "test",
        rule_version: "test",
      })
      const r = await validate()
      expect([r.status, r.data.code]).toEqual([409, "gate_not_met"])
      expect((await get("/runs")).data).toMatchObject({ runs: [], count: 0 })
    })

    it("rejects invalid bodies and queries with 400 and unknown IDs with 404", async () => {
      const id = good.link_id
      const { hash } = (await link()).catalogue
      const body = {
        kind: "safety",
        decision: "confirmed",
        reason_code: "evidence_reviewed",
        catalogue_hash: hash,
      }
      const cost = { market: "nl", kind: "shipping_cost_minor", value: "495" }
      const fee = { market: "nl", kind: "payment_fee_bp", value: "200" }
      const cases: [string, unknown][] = [
        ["/runs", {}],
        ["/runs", { link_id: id }],
        ["/runs", { link_id: id, store_id: storeA.id, force: true }],
        ["/runs", { link_id: "bad id!", store_id: storeA.id }],
        ["/runs", { link_id: id, store_id: "bad id!" }],
        ["/cost-inputs", cost],
        ["/cost-inputs", { ...fee, value: "1.5" }],
        ["/cost-inputs", { ...fee, value: "10001" }],
        ["/cost-inputs", { ...fee, link_id: id }],
        [`/links/${id}/cost-inputs`, fee],
        [`/links/${id}/cost-inputs`, { ...cost, market: "fr" }],
        [`/links/${id}/cost-inputs`, { ...cost, entered_by: "x" }],
        [`/links/${id}/attestations`, { ...body, kind: "quality" }],
        [`/links/${id}/attestations`, { ...body, reason_code: "Looks fine" }],
        [
          `/links/${id}/attestations`,
          { ...body, reason_code: "insufficient_evidence" },
        ],
        [`/links/${id}/attestations`, { ...body, catalogue_hash: undefined }],
        [`/links/${id}/attestations`, { ...body, decided_by: "x" }],
      ]
      for (const [p, b] of cases) {
        const r = await post(p, b)
        expect([p, b, r.status, r.data.code]).toEqual([
          p,
          b,
          400,
          "invalid_request",
        ])
      }
      for (const q of ["status=bogus", "limit=0", "page=2", "store_id=bad!"])
        expect((await get(`/runs?${q}`)).status).toBe(400)
      for (const q of ["store_id=bad!", "other=1"])
        expect((await get(`/links/${id}?${q}`)).status).toBe(400)
      for (const r of [
        await get(`/runs/vrun_nope?store_id=${storeA.id}`),
        await get("/links/splink_nope"),
        await validate("splink_nope"),
        await validate(good.link_id, "acstore_nope"),
        await get(`/links/${id}?store_id=acstore_nope`),
        await post("/links/splink_nope/cost-inputs", cost),
        await post("/links/splink_nope/attestations", body),
      ])
        expect(r.status).toBe(404)
    })

    it("lets an API key run a validation but not enter costs or attest", async () => {
      const before = await untouchable()
      const r = await post(
        "/runs",
        { link_id: good.link_id, store_id: storeA.id },
        apiKey
      )
      expect(r.status).toBe(201)
      // Nothing entered or attested yet.
      expect(r.data).toMatchObject({
        eligible: false,
        transition: null,
        lifecycle_state: 4,
        run: { status: "blocked" },
      })
      const { run } = (
        await get(`/runs/${r.data.run.id}?store_id=${storeA.id}`)
      ).data
      const open = run.results
        .filter((x: any) => x.mandatory && x.status === "blocked")
        .map((x: any) => x.check_id)
      expect(open.sort()).toEqual([
        "commercial.margin",
        "legal.ip",
        "legal.legal",
        "legal.safety",
        "readiness.all_mandatory",
        "shipping.cost",
      ])
      for (const x of [
        await post(
          "/cost-inputs",
          { market: "nl", kind: "payment_fee_bp", value: "1" },
          apiKey
        ),
        await post(
          `/links/${good.link_id}/cost-inputs`,
          { market: "nl", kind: "shipping_cost_minor", value: "1" },
          apiKey
        ),
        await attest("safety", {}, apiKey),
        await attest("safety", {}, ghost),
        // A deleted admin's token is still valid, but nobody is behind it.
        await post(
          "/runs",
          { link_id: good.link_id, store_id: storeA.id },
          ghost
        ),
      ])
        expect([x.status, x.data.code]).toEqual([403, "forbidden"])
      const data = await link()
      expect([data.cost_inputs, data.attestations]).toEqual([[], []])
      expect(data.latest_run.id).toBe(r.data.run.id)
      expect((await get(`/runs?link_id=${good.link_id}`)).data.count).toBe(1)
      expect(await untouchable()).toBe(before)
    })

    it("fails an invalid GTIN and does not trust an image from a host that is not listed", async () => {
      const r = await validate(bad.link_id)
      const { run } = (
        await get(`/runs/${r.data.run.id}?store_id=${storeA.id}`)
      ).data
      const status = Object.fromEntries(
        run.results.map((x: any) => [x.check_id, x.status])
      )
      expect(status).toMatchObject({
        "identity.gtin_valid": "failed",
        "images.valid": "blocked",
      })
      expect(run.status).toBe("failed")
      expect(await state(bad.link_id)).toBe(4)
    })

    it("refuses an attestation for content the admin did not see", async () => {
      const { hash } = (await link()).catalogue
      await setTitle("Testprodukt eins")
      const r = await attest("safety", { catalogue_hash: hash })
      expect([r.status, r.data.code]).toEqual([409, "catalogue_hash_outdated"])
      expect((await link()).attestations).toEqual([])
    })

    it("reaches state 5 and changes no price, status or supplier data", async () => {
      await enterCosts()
      await attestAll()

      // The feed text says "Nummer 1", which the claim screen flags.
      const flagged = await validate()
      expect(flagged.data).toMatchObject({
        eligible: false,
        transition: null,
        run: { status: "requires_owner_approval" },
      })
      expect((await attest("claims")).status).toBe(201)

      const before = await untouchable()
      const r = await validate()
      expect(r.status).toBe(201)
      expect(r.data).toMatchObject({
        eligible: true,
        reason: null,
        transition: { from: 4, to: 5 },
        lifecycle_state: 5,
        run: { status: "passed_with_warnings" },
      })
      expect(await untouchable()).toBe(before)

      const events = await (
        container.resolve(LIFECYCLE_MODULE) as any
      ).listEvents(good.link_id)
      expect(events[events.length - 1]).toMatchObject({
        from: 4,
        to: 5,
        actor_type: "admin",
        actor_id: userId,
        evidence_ref: r.data.run.id,
        rule_version: "validation-v1",
      })
      const { run } = (
        await get(`/runs/${r.data.run.id}?store_id=${storeA.id}`)
      ).data
      const gtin = run.results.find(
        (x: any) => x.check_id === "identity.gtin_valid"
      )
      expect(gtin.details.gtins_checked).toBe(1)
      const option = run.results.find(
        (x: any) => x.check_id === "shipping.option"
      )
      // Store A sells in NL only. The seeded shipping option is a real rate
      // (D-045), no longer the demo option, so no market is demo-only.
      expect(option.status).toBe("passed")
      expect(option.details.demo_markets).toBeUndefined()
      expect(r.data.run.store_id).toBe(storeA.id)

      const data = await link()
      expect(data).toMatchObject({
        store_id: storeA.id,
        lifecycle_state: 5,
        effective_status: "passed_with_warnings",
        eligible: true,
        reasons: [],
        latest_run: { id: r.data.run.id },
      })
      // Eligibility is per link and store.
      expect(await link(storeB.id)).toMatchObject({
        eligible: false,
        reasons: ["no_finished_run"],
      })
      const noStore = (await get(`/links/${good.link_id}`)).data
      expect(noStore).toMatchObject({ store_id: null, eligible: false })
      expect(noStore.reasons).toContain("store_required")
      expect(data.attestations).toHaveLength(4)
      expect(data.attestations.every((a: any) => a.current)).toBe(true)
      expect(data.cost_inputs).toHaveLength(6)

      const list = await get(
        `/runs?link_id=${good.link_id}&status=passed_with_warnings&limit=1`
      )
      expect(list.data).toMatchObject({ count: 1, limit: 1, offset: 0 })
      expect(list.data.runs[0].id).toBe(r.data.run.id)
    })

    it("stays in state 5 when the CLI validates it again", async () => {
      await reachState5()
      const r = await validationRun({
        container,
        args: [good.link_id, storeA.id],
      } as any)
      // Same link and store: a new eligible run, no new transition.
      expect(r).toMatchObject({
        run: { store_id: storeA.id },
        eligible: true,
        transition: null,
      })
      expect((await link()).eligible).toBe(true)
      const events = await (
        container.resolve(LIFECYCLE_MODULE) as any
      ).listEvents(good.link_id)
      expect(
        events.some((e: any) => e.actor_id === VALIDATION_CLI_ACTOR_ID)
      ).toBe(false)
      expect(await state()).toBe(5)
      await expect(
        validationRun({ container, args: [good.link_id] } as any)
      ).rejects.toThrow(/usage/)
    })

    it("answers 423 while another run holds the link", async () => {
      const locking = container.resolve(Modules.LOCKING)
      const key = validationLockKey(good.link_id)
      await locking.acquire(key, { ownerId: "other", expire: 60 })
      const r = await validate()
      expect([r.status, r.data.code]).toEqual([423, "validation_in_progress"])
      await locking.release(key, { ownerId: "other" })
      expect((await validate()).status).toBe(201)
    })

    it("is not eligible after a store price edit, and eligible again when undone", async () => {
      await reachState5()
      // The general price is not a store price: it changes nothing.
      await setPrice(good.variants[0], 41.95)
      expect((await link()).eligible).toBe(true)
      await setStorePrice(storeA.id, [good.variants[0]], 4195)
      expect(await link()).toMatchObject({
        lifecycle_state: 5,
        eligible: false,
        reasons: ["prices_changed"],
        rerun_required: true,
      })
      await setStorePrice(storeA.id, [good.variants[0]], PRICE_A)
      expect((await link()).eligible).toBe(true)
    })

    it("is not eligible after a price list is added, and a new run blocks", async () => {
      await reachState5()
      await createPriceListsWorkflow(container).run({
        input: {
          price_lists_data: [
            {
              title: "Test sale",
              description: "synthetic",
              status: "active",
              prices: [
                {
                  variant_id: good.variants[0],
                  currency_code: "eur",
                  amount: 1,
                },
              ],
            } as any,
          ],
        },
      })
      expect(await link()).toMatchObject({
        lifecycle_state: 5,
        eligible: false,
        reasons: ["prices_changed"],
      })
      const r = await validate()
      expect(r.data).toMatchObject({
        eligible: false,
        transition: { from: 5, to: 3 },
      })
      expect(await resultOf(r.data.run.id, "commercial.margin")).toMatchObject({
        status: "blocked",
      })
    })

    it("is not eligible after an automatic promotion starts, and a new run blocks", async () => {
      await reachState5()
      const promotion = (code: string, target_type: string) => ({
        code,
        type: "standard",
        status: "active",
        is_automatic: true,
        application_method: {
          type: "percentage",
          target_type,
          allocation: "across",
          value: 10,
          currency_code: "eur",
        },
      })
      // Free shipping lowers no item price: still eligible.
      await createPromotionsWorkflow(container).run({
        input: {
          promotionsData: [promotion("E2E-SHIP", "shipping_methods") as any],
        },
      })
      expect((await link()).eligible).toBe(true)

      await createPromotionsWorkflow(container).run({
        input: { promotionsData: [promotion("E2E-ORDER", "order") as any] },
      })
      expect(await link()).toMatchObject({
        lifecycle_state: 5,
        eligible: false,
        reasons: ["prices_changed"],
      })
      const r = await validate()
      expect(r.data).toMatchObject({
        eligible: false,
        transition: { from: 5, to: 3 },
      })
      expect(
        await resultOf(r.data.run.id, "commercial.no_promotion")
      ).toMatchObject({ status: "blocked" })
    })

    it("blocks a subtitle that Dutch customers would read in German", async () => {
      await enterCosts()
      await updateProductsWorkflow(container).run({
        input: {
          selector: { id: good.product_id },
          update: { subtitle: "Für jeden Tag" },
        },
      })
      await attestAll()
      expect((await attest("claims")).status).toBe(201)
      const r = await validate()
      expect(r.data).toMatchObject({ eligible: false, transition: null })
      const check = await resultOf(r.data.run.id, "content.locales_complete")
      expect(check.status).toBe("blocked")
      expect(check.details.untranslated).toContain("nl-NL.subtitle")
      expect((await link()).catalogue.untranslated).toContainEqual({
        locale: "nl-NL",
        field: "subtitle",
      })
    })

    it("is not eligible once the supplier is paused, and a new run fails", async () => {
      await reachState5()
      await (container.resolve(SUPPLIER_MODULE) as any).setStatus(
        SUPPLIER_ID,
        "paused"
      )
      expect(await link()).toMatchObject({
        eligible: false,
        reasons: ["supplier_inactive"],
      })
      const r = await validate()
      expect(r.data.transition).toEqual({ from: 5, to: 3 })
      expect((await resultOf(r.data.run.id, "supplier.active")).status).toBe(
        "failed"
      )
    })

    it("is not eligible after a title edit, and a new run moves it back to 3", async () => {
      await reachState5()
      await setTitle("Testprodukt zwei")
      const data = await link()
      expect(data).toMatchObject({
        eligible: false,
        reasons: ["catalogue_changed"],
      })
      expect(data.attestations.some((a: any) => a.current)).toBe(false)
      const r = await validate()
      expect(r.data).toMatchObject({
        eligible: false,
        transition: { from: 5, to: 3 },
        lifecycle_state: 3,
      })
      expect(await state()).toBe(3)
    })

    // ----- validation per store (section 7.2, AG-007-04) -------------------

    /** Reaches state 5 through store A, then validates for store B too. */
    async function bothStoresEligible() {
      await reachState5()
      const b = await validate(good.link_id, storeB.id)
      expect(b.status).toBe(201)
      expect(b.data).toMatchObject({
        eligible: true,
        transition: null,
        run: { store_id: storeB.id },
      })
      return b.data.run.id as string
    }

    it("prices each store's run with its own list", async () => {
      await bothStoresEligible()
      const runs = (await get(`/runs?link_id=${good.link_id}`)).data.runs
      const amounts = async (store_id: string) => {
        const run = runs.find((x: any) => x.store_id === store_id)
        const margin = await resultOf(run.id, "commercial.margin", store_id)
        return margin.details.pairs.map((p: any) => [
          p.market,
          p.calculation.gross_price,
        ])
      }
      expect(await amounts(storeA.id)).toEqual(
        good.variants.map(() => ["nl", String(PRICE_A)])
      )
      expect(await amounts(storeB.id)).toEqual(
        good.variants.map(() => ["de", String(PRICE_B)])
      )
      const filtered = await get(
        `/runs?link_id=${good.link_id}&store_id=${storeB.id}`
      )
      expect(filtered.data.count).toBe(1)
    })

    it("expires only store B when store B's price changes", async () => {
      const runB = await bothStoresEligible()
      await setStorePrice(storeB.id, [good.variants[0]], PRICE_B + 100)
      expect(await link(storeA.id)).toMatchObject({
        eligible: true,
        reasons: [],
      })
      expect(await link(storeB.id)).toMatchObject({
        lifecycle_state: 5,
        eligible: false,
        reasons: ["prices_changed"],
        rerun_required: false,
      })
      const r = await validationExpire({
        container,
        args: [good.link_id],
      } as any)
      expect(r).toMatchObject({
        outcome: "expired",
        reasons: ["prices_changed"],
        transition: null,
      })
      expect(
        (await get(`/runs/${runB}?store_id=${storeB.id}`)).data.run
          .effective_status
      ).toBe("expired")
      expect((await link(storeA.id)).eligible).toBe(true)
      expect(await state()).toBe(5)
    })

    it("does not block on the store's own list, but on a second list for its channel", async () => {
      await bothStoresEligible()
      await createPriceListsWorkflow(container).run({
        input: {
          price_lists_data: [
            {
              title: "Second list on store B",
              description: "synthetic",
              type: "override",
              status: "active",
              rules: { sales_channel_id: [storeB.sales_channel_id] },
              prices: [
                {
                  variant_id: good.variants[0],
                  currency_code: "eur",
                  amount: 20,
                },
              ],
            } as any,
          ],
        },
      })
      // Store A never sees store B's lists.
      expect((await link(storeA.id)).eligible).toBe(true)
      expect(await link(storeB.id)).toMatchObject({
        eligible: false,
        reasons: ["prices_changed"],
      })
      const r = await validate(good.link_id, storeB.id)
      expect(r.data).toMatchObject({ eligible: false, transition: null })
      expect(
        await resultOf(r.data.run.id, "commercial.margin", storeB.id)
      ).toMatchObject({
        status: "blocked",
      })
      expect(await state()).toBe(5)
    })

    it("blocks a quantity tier on the store's channel", async () => {
      await reachState5()
      await createPriceListsWorkflow(container).run({
        input: {
          price_lists_data: [
            {
              title: "Tier on store A",
              description: "synthetic",
              type: "override",
              status: "active",
              rules: { sales_channel_id: [storeA.sales_channel_id] },
              prices: [
                {
                  variant_id: good.variants[0],
                  currency_code: "eur",
                  amount: 30,
                  min_quantity: 3,
                },
              ],
            } as any,
          ],
        },
      })
      const r = await validate()
      expect(r.data).toMatchObject({
        eligible: false,
        transition: { from: 5, to: 3 },
      })
      expect(await resultOf(r.data.run.id, "commercial.margin")).toMatchObject({
        status: "blocked",
      })
    })

    it("fails a margin below 20 % in one store only", async () => {
      await reachState5()
      await setStorePrice(storeB.id, good.variants, 1000)
      const r = await validate(good.link_id, storeB.id)
      expect(r.data).toMatchObject({
        eligible: false,
        transition: null,
        run: { status: "failed" },
      })
      expect(
        await resultOf(r.data.run.id, "commercial.margin", storeB.id)
      ).toMatchObject({
        status: "failed",
      })
      expect((await link(storeA.id)).eligible).toBe(true)
      expect(await state()).toBe(5)
    })

    it("refuses a store that fails its setup check, and writes nothing", async () => {
      await container
        .resolve(Modules.SALES_CHANNEL)
        .updateSalesChannels(storeB.sales_channel_id, { is_disabled: true })
      const r = await validate(good.link_id, storeB.id)
      expect([r.status, r.data.code]).toEqual([409, "store_misconfigured"])
      expect((await get(`/runs?link_id=${good.link_id}`)).data.count).toBe(0)
    })
  },
})
